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
    readonly kind: "refresh" | "accept";
    readonly capture: ComparisonCapture;
    readonly isCurrent: () => boolean;
    readonly complete: (baseline: ComparisonBaseline) => boolean;
    readonly cancel: () => void;
    readonly finish: () => void;
}
export interface ComparisonReversion {
    readonly kind: "revert";
    readonly capture: ComparisonCapture & Readonly<{ generation: number; selectionSet: SelectionSet }>;
    readonly isCurrent: () => boolean;
    readonly complete: () => boolean;
    readonly cancel: () => void;
    readonly finish: () => void;
}
/** Exact hunk from one comparison run. Its action expires when either side changes. */
export interface ComparisonHunk extends DiffHunk {
    readonly revert: () => boolean;
}
export interface ComparisonController extends Observable<ComparisonSnapshot> {
    readonly view: DocumentView;
    readonly advance: (workBudget?: number) => ComparisonSnapshot;
    readonly hunkAt: (index: number) => ComparisonHunk | undefined;
    readonly replaceBaseline: (baseline: ComparisonBaseline | "saved") => boolean;
    readonly beginRefresh: () => ComparisonTicket;
    readonly beginAcceptance: () => ComparisonTicket;
    readonly beginReversion: () => ComparisonReversion;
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
