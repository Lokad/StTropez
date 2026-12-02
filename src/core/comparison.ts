import { throwError } from "./bounds.ts";
import { emptyList } from "./empty-list.ts";
import { TextBuffer } from "./text-buffer.ts";
import { createTextDiff } from "./diff.ts";
import type { DiffHunk, DiffProgress } from "./diff.ts";
import { Store } from "./observable.ts";
import { validateWorkBudget } from "./kernel-cursor.ts";
import { mapComparisonHunks } from "./comparison-presentation.ts";
import type { Observable } from "./observable.ts";
import type { DocumentId, DocumentSnapshot, DocumentView, Workspace } from "./workspace.ts";

export interface ComparisonBaseline<Text extends string | TextBuffer = string | TextBuffer> {
    readonly text: Text;
    readonly version: string | null;
}
export interface ComparisonSnapshot {
    readonly status: "running" | "ready" | "failed" | "expired" | "disposed";
    readonly generation: number;
    readonly baseline: (ComparisonBaseline<TextBuffer> & Readonly<{ epoch: number }>) | null;
    readonly working: DocumentSnapshot | null;
    /** Exact when ready; while running, mapped prior hunks are presentation only. */
    readonly hunks: readonly DiffHunk[];
    readonly progress: DiffProgress | null;
    readonly failure: string | null;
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
    readonly dispose: () => void;
}
function baseline(
    value: ComparisonBaseline,
    epoch: number
): ComparisonBaseline<TextBuffer> & Readonly<{ epoch: number }> {
    const text = typeof value.text === "string" ? TextBuffer.from(value.text) : value.text;
    return Object.freeze({ text, version: value.version, epoch });
}

/** The browser can project an external reference into a retained document in the same publication. */
export function compareText(
    workspace: Workspace,
    documentId: DocumentId,
    initial: ComparisonBaseline | DocumentId | "saved",
    options: Readonly<{ view?: DocumentView; onListenerError?: (error: unknown) => void }> = {},
    projectReference?: (next: ComparisonBaseline<TextBuffer>) => boolean
): ComparisonController {
    const resource = workspace.resource(documentId);
    const document = workspace.document(documentId);
    let followSaved = initial === "saved";
    const referenceDocument =
        typeof initial === "string" && initial !== "saved" ? workspace.observeDocument(initial) : undefined;
    const fromDocument = (value: DocumentSnapshot, epoch: number) =>
        baseline({ text: value.buffer, version: String(value.revision) }, epoch);
    const initialBaseline =
        initial === "saved"
            ? baseline(workspace.savedBaseline(documentId), 0)
            : typeof initial === "string"
              ? fromDocument(workspace.document(initial), 0)
              : baseline(initial, 0);
    if (options.view) workspace.requireView(documentId, options.view);
    const retention = workspace.acquire(documentId);
    let view: DocumentView;
    try {
        view = options.view ?? workspace.createDocumentView(documentId);
    } catch (error) {
        retention.dispose();
        throw error;
    }
    const referenceLease = referenceDocument && workspace.acquire(referenceDocument.getSnapshot()!.documentId);
    const scope = workspace.createNotificationScope(options.onListenerError);
    const state = new Store<ComparisonSnapshot>(
        Object.freeze({
            status: "running",
            generation: 0,
            baseline: initialBaseline,
            working: document,
            hunks: emptyList,
            progress: null,
            failure: null
        }),
        scope
    );
    let job: ReturnType<typeof createTextDiff> | undefined = createTextDiff(initialBaseline.text, document.buffer),
        disposed = false;
    const publish = (next: ComparisonSnapshot) => {
        scope.publish(state, Object.freeze(next));
    };
    const live = () =>
        !disposed &&
        state.get().baseline !== null &&
        workspace.ownsDocumentView(view) &&
        (!referenceDocument || !!referenceDocument.getSnapshot());
    const canAccept = () => live() && resource.metadata.getSnapshot().capabilities.edit.includes("human");
    function expire(): void {
        job?.dispose();
        job = undefined;
        publish({
            status: "expired",
            generation: state.get().generation + 1,
            baseline: null,
            working: null,
            hunks: emptyList,
            progress: null,
            failure: null
        });
    }
    function restart(
        reference: ComparisonBaseline<TextBuffer> & Readonly<{ epoch: number }>,
        working: DocumentSnapshot
    ): void {
        const previous = state.get(),
            change = working.change;
        const hunks =
            previous.baseline === reference &&
            previous.working &&
            change?.previousRevision === previous.working.revision
                ? mapComparisonHunks(
                      reference.text,
                      previous.working.buffer,
                      working.buffer,
                      change.mapping,
                      previous.hunks
                  )
                : emptyList;
        job?.dispose();
        job = createTextDiff(reference.text, working.buffer);
        publish({
            status: "running",
            generation: previous.generation + 1,
            baseline: reference,
            working,
            hunks,
            progress: null,
            failure: null
        });
    }
    const update = () => {
        if (disposed || state.get().status === "expired") return;
        if (!live()) expire();
        else {
            const current = workspace.document(documentId),
                previous = state.get(),
                base = previous.baseline!,
                followed = referenceDocument?.getSnapshot();
            const saved = followSaved && workspace.savedBaseline(documentId);
            if (saved && (base.text !== saved.text || base.version !== saved.version))
                restart(baseline(saved, base.epoch + 1), current);
            else if (followed && base.version !== String(followed.revision))
                restart(fromDocument(followed, base.epoch + 1), current);
            else if (previous.working?.revision !== current.revision) restart(base, current);
        }
    };
    const stopDocument = resource.subscribe(update);
    let stopSaved = followSaved ? workspace.onSavedBaseline(documentId, update) : undefined;
    const stopReference = referenceDocument?.subscribe(update);
    function install(reference: ComparisonBaseline, follow = false): boolean {
        const next = baseline(reference, state.get().baseline!.epoch + 1);
        return scope.batch(() => {
            if (projectReference && !projectReference(next)) return false;
            if (followSaved !== follow) {
                stopSaved?.();
                stopSaved = follow ? workspace.onSavedBaseline(documentId, update) : undefined;
                followSaved = follow;
            }
            restart(next, workspace.document(documentId));
            return true;
        });
    }
    return Object.freeze<ComparisonController>({
        ...state.observable,
        view,
        advance: (workBudget = 32768) => {
            scope.assertWritable();
            validateWorkBudget(workBudget, "Comparison");
            if (job && !live()) expire();
            if (job && live()) {
                try {
                    const progress = job.next(workBudget),
                        previous = state.get();
                    if (progress.status === "ready") {
                        job.dispose();
                        job = undefined;
                    }
                    publish({
                        ...previous,
                        status: progress.status === "ready" ? "ready" : "running",
                        progress,
                        hunks: progress.status === "ready" ? progress.hunks : previous.hunks
                    });
                } catch (error) {
                    job?.dispose();
                    job = undefined;
                    publish({
                        ...state.get(),
                        status: "failed",
                        failure: error instanceof Error ? error.message : "Comparison failed.",
                        hunks: emptyList
                    });
                }
            }
            return state.get();
        },
        hunkAt: (index: number) => {
            const { status, generation, hunks } = state.get(),
                hunk = hunks[index];
            if (status !== "ready" || !Number.isSafeInteger(index) || !hunk) return;
            return Object.freeze({
                ...hunk,
                revert: () => {
                    scope.assertWritable();
                    const current = state.get();
                    if (
                        !canAccept() ||
                        generation !== current.generation ||
                        current.status !== "ready" ||
                        !current.working ||
                        !current.baseline
                    )
                        return false;
                    const insert = current.baseline.text.slice(hunk.baseline.from, hunk.baseline.to);
                    return (
                        workspace.edit({
                            documentId,
                            expectedRevision: current.working.revision,
                            origin: "human",
                            view,
                            kind: "replace",
                            edits: [{ from: hunk.working.from, to: hunk.working.to, insert }],
                            selection: { anchor: hunk.working.from, head: hunk.working.from }
                        }).status === "done"
                    );
                }
            });
        },
        replaceBaseline: (value) => {
            scope.assertWritable();
            if (referenceDocument) throwError("A followed reference changes through its workspace document.");
            if (!live()) return false;
            if (value === "saved" && followSaved) return true;
            return install(value === "saved" ? workspace.savedBaseline(documentId) : value, value === "saved");
        },
        dispose: function dispose() {
            if (disposed || scope.deferCleanup(dispose)) return;
            retention.dispose();
            disposed = true;
            stopDocument();
            stopSaved?.();
            stopReference?.();
            referenceLease?.dispose();
            job?.dispose();
            job = undefined;
            if (!options.view) view.dispose();
            publish({
                status: "disposed",
                generation: state.get().generation + 1,
                baseline: null,
                working: null,
                hunks: emptyList,
                progress: null,
                failure: null
            });
            state.close("Comparison");
        }
    });
}
