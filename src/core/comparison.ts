import { throwError } from "./bounds.ts";
import { emptyList } from "./empty-list.ts";
import { TextBuffer } from "./text-buffer.ts";
import { TextDiff } from "./diff.ts";
import type { DiffHunk, DiffProgress } from "./diff.ts";
import { Store } from "./observable.ts";
import { validateWorkBudget } from "./kernel-cursor.ts";
import { mapComparisonHunks } from "./comparison-presentation.ts";
import type { Observable } from "./observable.ts";
import type { DocumentId, DocumentSnapshot, DocumentView, Workspace } from "./workspace.ts";
import type { SelectionSet } from "./selections.ts";

export interface ComparisonBaseline {
    readonly buffer: TextBuffer;
    readonly version: string | null;
}
export interface ComparisonSnapshot {
    readonly status: "running" | "ready" | "failed" | "expired" | "disposed";
    readonly generation: number;
    readonly baseline: (ComparisonBaseline & Readonly<{ epoch: number }>) | null;
    readonly working: DocumentSnapshot | null;
    /** Exact when ready; while running, mapped prior hunks are presentation only. */
    readonly hunks: readonly DiffHunk[];
    readonly progress: DiffProgress | null;
    readonly failure: string | null;
}
export interface ComparisonCapture {
    readonly baselineEpoch: number;
    readonly baselineVersion: string | null;
    readonly working: DocumentSnapshot;
    readonly serverVersion: string | null;
}
export interface ComparisonTicket {
    /** Distinguishes a baseline refresh from acceptance of the working version. */
    readonly kind: "refresh" | "accept";
    /** Versions of both sides when the operation began. */
    readonly capture: ComparisonCapture;
    /** Check whether the captured state still matches its owner. */
    readonly isCurrent: () => boolean;
    /** Install the supplied baseline while the ticket is current. */
    readonly complete: (baseline: ComparisonBaseline) => boolean;
    /** Expire the current operation and release its pending work. */
    readonly cancel: () => void;
    /** Retire the ticket and release its retention. */
    readonly finish: () => void;
}
export interface ComparisonReversion {
    /** Identifies a pending reversion of the working document. */
    readonly kind: "revert";
    /** Versions of both sides and the working selection at capture time. */
    readonly capture: ComparisonCapture & Readonly<{ generation: number; selectionSet: SelectionSet }>;
    /** Check whether the captured state still matches its owner. */
    readonly isCurrent: () => boolean;
    /** Replace the working text with its baseline while the capture is current. */
    readonly complete: () => boolean;
    /** Expire the current operation and release its pending work. */
    readonly cancel: () => void;
    /** Retire the reversion and release its retention. */
    readonly finish: () => void;
}
/** Exact hunk from one comparison run. Its action expires when either side changes. */
export interface ComparisonHunk extends DiffHunk {
    /** Restore this working hunk from its captured baseline. */
    readonly revert: () => boolean;
}
export interface ComparisonController extends Observable<ComparisonSnapshot> {
    /** The working view used for selections and reversions. */
    readonly view: DocumentView;
    /** Spend one work budget comparing the working and baseline buffers. */
    readonly advance: (workBudget?: number) => ComparisonSnapshot;
    /** Read the current hunk at a zero-based index. */
    readonly hunkAt: (index: number) => ComparisonHunk | undefined;
    /** Compare against a supplied buffer or follow the workspace’s saved baseline. */
    readonly replaceBaseline: (baseline: ComparisonBaseline | "saved") => boolean;
    /** Capture the current comparison before fetching a replacement baseline. */
    readonly beginRefresh: () => ComparisonTicket;
    /** Capture the working version before accepting a new baseline. */
    readonly beginAcceptance: () => ComparisonTicket;
    /** Capture the working revision and selections before reverting the document. */
    readonly beginReversion: () => ComparisonReversion;
    /** Release this handle and its owned resources. */
    readonly dispose: () => void;
}
function baseline(value: ComparisonBaseline, epoch: number): ComparisonBaseline & Readonly<{ epoch: number }> {
    return Object.freeze({ buffer: value.buffer, version: value.version, epoch });
}

/** The browser can project an external reference into a retained document in the same publication. */
export function compareText(workspace: Workspace, documentId: DocumentId, initial: ComparisonBaseline | DocumentId | "saved",
    options: Readonly<{ view?: DocumentView; onListenerError?: (error: unknown) => void }> = {},
    projectReference?: (next: ComparisonBaseline) => boolean): ComparisonController {
    const resource = workspace.resource(documentId);
    const document = workspace.document(documentId);
    let followSaved = initial === "saved";
    const referenceDocument = typeof initial === "string" && initial !== "saved" ? workspace.observeDocument(initial) : undefined;
    const fromDocument = (value: DocumentSnapshot, epoch: number) => baseline({ buffer: value.buffer, version: String(value.revision) }, epoch);
    const initialBaseline = initial === "saved" ? baseline(workspace.savedBaseline(documentId), 0) : typeof initial === "string" ? fromDocument(workspace.document(initial), 0) : baseline(initial, 0);
    if (options.view) workspace.requireView(documentId, options.view);
    const retention = workspace.acquire(documentId);
    let view: DocumentView;
    try { view = options.view ?? workspace.createDocumentView(documentId); } catch (error) { retention.dispose(); throw error; }
    const referenceLease = referenceDocument && workspace.acquire(referenceDocument.getSnapshot()!.documentId);
    const scope = workspace.createNotificationScope(options.onListenerError);
    const state = new Store<ComparisonSnapshot>(Object.freeze({ status: "running", generation: 0, baseline: initialBaseline,
        working: document, hunks: emptyList, progress: null, failure: null }), scope);
    let job: TextDiff | undefined = new TextDiff(initialBaseline.buffer, document.buffer), disposed = false;
    let refreshGeneration = 0, acceptanceGeneration = 0, reversionGeneration = 0;
    let reversionPolicy = resource.metadata.getSnapshot(), reversionPolicyGeneration = 0;
    const pending = new Set<() => void>();
    const publish = (next: ComparisonSnapshot) => { scope.publish(state, Object.freeze(next)); };
    const live = () => !disposed && state.get().baseline !== null && workspace.ownsDocumentView(view)
        && resource.getSnapshot().state === "ready" && (!referenceDocument || !!referenceDocument.getSnapshot());
    const canAccept = () => live() && resource.metadata.getSnapshot().capabilities.edit.includes("human");
    function expire(): void {
        job?.dispose(); job = undefined;
        publish({ status: "expired", generation: state.get().generation + 1, baseline: null, working: null, hunks: emptyList, progress: null, failure: null });
    }
    function restart(reference: ComparisonBaseline & Readonly<{ epoch: number }>, working: DocumentSnapshot): void {
        const previous = state.get(), change = working.change;
        const hunks = previous.baseline === reference && previous.working && change?.previousRevision === previous.working.revision
            ? mapComparisonHunks(reference.buffer, previous.working.buffer, working.buffer, change.mapping, previous.hunks) : emptyList;
        job?.dispose(); job = new TextDiff(reference.buffer, working.buffer);
        publish({ status: "running", generation: previous.generation + 1, baseline: reference, working, hunks, progress: null, failure: null });
    }
    const update = () => {
        if (disposed || state.get().status === "expired") return;
        const metadata = resource.metadata.getSnapshot();
        if (metadata.capabilities !== reversionPolicy.capabilities || metadata.serverVersion !== reversionPolicy.serverVersion) reversionPolicyGeneration++;
        reversionPolicy = metadata;
        if (!live()) expire();
        else {
            const current = workspace.document(documentId), previous = state.get(), base = previous.baseline!, followed = referenceDocument?.getSnapshot();
            const saved = followSaved && workspace.savedBaseline(documentId);
            if (saved && (base.buffer !== saved.buffer || base.version !== saved.version)) restart(baseline(saved, base.epoch + 1), current);
            else if (followed && base.version !== String(followed.revision)) restart(fromDocument(followed, base.epoch + 1), current);
            else if (previous.working?.revision !== current.revision) restart(base, current);
        }
    };
    const stopDocument = resource.subscribe(update);
    const stopReference = referenceDocument?.subscribe(update);
    function install(reference: ComparisonBaseline, follow = false): boolean {
        const next = baseline(reference, state.get().baseline!.epoch + 1);
        return scope.batch(() => {
            if (projectReference && !projectReference(next)) return false;
            followSaved = follow;
            restart(next, workspace.document(documentId));
            return true;
        });
    }
    function reserve() {
        const lease = workspace.acquire(documentId);
        const finish = () => {
            if (scope.deferCleanup(finish) || !pending.delete(finish)) return;
            lease.dispose();
        };
        pending.add(finish);
        return finish;
    }
    function begin(kind: "refresh" | "accept"): ComparisonTicket {
        scope.assertWritable();
        if (referenceDocument || followSaved) throwError("A followed reference changes through its workspace document.");
        if (!(kind === "accept" ? canAccept() : live())) throwError("Comparison command is unavailable.");
        const previous = state.get(), reference = previous.baseline!, working = workspace.document(documentId);
        const capture: ComparisonCapture = Object.freeze({ baselineEpoch: reference.epoch, baselineVersion: reference.version,
            working, serverVersion: resource.metadata.getSnapshot().serverVersion });
        const generation = kind === "refresh" ? ++refreshGeneration : ++acceptanceGeneration;
        const finish = reserve();
        const isCurrent = () => pending.has(finish) && live() && state.get().baseline!.epoch === capture.baselineEpoch
            && generation === (kind === "refresh" ? refreshGeneration : acceptanceGeneration);
        return Object.freeze({ kind, capture, isCurrent, complete: (value: ComparisonBaseline) => {
            scope.assertWritable();
            try {
                if (!isCurrent() || (kind === "accept" && !canAccept())) return false;
                // Acceptance always advances to the captured revision, even if more human edits arrived.
                if (kind === "accept" && value.buffer !== capture.working.buffer) throwError("Acceptance must use its captured working buffer.");
                return install(value);
            } finally { finish(); }
        }, cancel: finish, finish });
    }
    function beginReversion(): ComparisonReversion {
        scope.assertWritable(); const current = state.get();
        if (!canAccept() || current.status !== "ready" || !current.baseline || !current.working) throwError("Comparison reversion is unavailable.");
        const capture = Object.freeze({ baselineEpoch: current.baseline.epoch, baselineVersion: current.baseline.version,
            working: current.working, serverVersion: resource.metadata.getSnapshot().serverVersion,
            generation: current.generation, selectionSet: view.getSnapshot().selectionSet });
        const refresh = refreshGeneration, acceptance = acceptanceGeneration,
            policy = reversionPolicyGeneration, generation = ++reversionGeneration;
        const finish = reserve();
        const isCurrent = () => pending.has(finish) && canAccept() && policy === reversionPolicyGeneration && generation === reversionGeneration && refresh === refreshGeneration && acceptance === acceptanceGeneration
            && state.get().generation === capture.generation && workspace.document(documentId).revision === capture.working.revision
            && view.getSnapshot().selectionSet === capture.selectionSet && resource.metadata.getSnapshot().serverVersion === capture.serverVersion;
        return Object.freeze({ kind: "revert", capture, isCurrent, complete: () => {
            scope.assertWritable();
            try {
                if (!isCurrent()) return false;
                if (!current.hunks.length) return true;
                // Reuse finished comparison hunks: one original-coordinate transaction, no
                // new diff, full-document export or history mechanism. Other views map normally.
                const edits = current.hunks.map(hunk => ({ from: hunk.working.from, to: hunk.working.to,
                    insert: current.baseline!.buffer.slice(hunk.baseline.from, hunk.baseline.to) }));
                return workspace.edit({ documentId, expectedRevision: capture.working.revision, origin: "human", view,
                    kind: "replace", edits }).status === "done";
            } finally { finish(); }
        }, cancel: finish, finish });
    }
    return Object.freeze<ComparisonController>({ ...state.observable, view, advance: (workBudget = 32768) => {
        scope.assertWritable();
        validateWorkBudget(workBudget, "Comparison");
        if (job && !live()) expire();
        if (job && live()) {
            try {
                const progress = job.next(workBudget), previous = state.get();
                if (progress.status === "ready") { job.dispose(); job = undefined; }
                publish({ ...previous, status: progress.status === "ready" ? "ready" : "running", progress, hunks: progress.status === "ready" ? progress.hunks : previous.hunks });
            } catch (error) {
                job?.dispose(); job = undefined;
                publish({ ...state.get(), status: "failed", failure: error instanceof Error ? error.message : "Comparison failed.", hunks: emptyList });
            }
        }
        return state.get();
    }, hunkAt: (index: number) => {
        const { status, generation, hunks } = state.get(), hunk = hunks[index];
        if (status !== "ready" || !Number.isSafeInteger(index) || !hunk) return;
        return Object.freeze({ ...hunk, revert: () => {
            scope.assertWritable(); const current = state.get();
            if (!canAccept() || generation !== current.generation || current.status !== "ready" || !current.working || !current.baseline) return false;
            const insert = current.baseline.buffer.slice(hunk.baseline.from, hunk.baseline.to);
            return workspace.edit({ documentId, expectedRevision: current.working.revision, origin: "human", view,
                kind: "replace", edits: [{ from: hunk.working.from, to: hunk.working.to, insert }],
                selection: { anchor: hunk.working.from, head: hunk.working.from } }).status === "done";
        } });
    }, replaceBaseline: value => {
        scope.assertWritable();
        if (referenceDocument) throwError("A followed reference changes through its workspace document.");
        if (!live()) return false;
        if (value === "saved" && followSaved) return true;
        return install(value === "saved" ? workspace.savedBaseline(documentId) : value, value === "saved");
    },
    beginRefresh: () => begin("refresh"), beginAcceptance: () => begin("accept"), beginReversion, dispose: function dispose() {
        if (disposed || scope.deferCleanup(dispose)) return;
        retention.dispose();
        for (const finish of [...pending]) finish();
        disposed = true; stopDocument(); stopReference?.(); referenceLease?.dispose(); job?.dispose(); job = undefined;
        if (!options.view) view.dispose();
        publish({ status: "disposed", generation: state.get().generation + 1, baseline: null, working: null, hunks: emptyList, progress: null, failure: null });
        state.close("Comparison");
    } });
}
