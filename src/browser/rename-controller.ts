import type { Observable } from "../core/observable.ts";
import type { LanguageRefusal, LanguageServices } from "./editor-language.ts";
import { renameMethod } from "../protocol/lsp-methods.ts";
import { mountRenamePopup, type RenamePopupOptions } from "./rename-popup.ts";
import { onAbort } from "./listen.ts";
import { emptyList } from "../core/empty-list.ts";
import { languageReview, releaseDocumentJob } from "./language-review.ts";
import { changedTextEdits, changesText } from "../core/changes.ts";
import { viewUnavailable, done, failed, refused, stale, type Outcome } from "../core/outcome.ts";
import { changedDocument, type ChangedDocument } from "./language-command.ts";
import { renameClient, type LspRenameClient } from "../protocol/lsp-rename.ts";
import { asError, isStaleRequest } from "../protocol/wire.ts";
import type { LspWorkspaceEdit } from "../protocol/lsp-features.ts";
import { applyLspWorkspaceEdit } from "../protocol/lsp-workspace-edit.ts";
import type { LspEditNotes } from "../protocol/lsp-workspace-edit.ts";
import type { LspDocumentOwner } from "../protocol/lsp-client.ts";
import type { CapturedViewRequest } from "./captured-view.ts";
import { retainEditProject, writableEdit } from "./edit-project.ts";
import type { TextEditor } from "./text-editor.ts";

type Changes = readonly ChangedDocument[];

export interface RenamePreview {
    /** Proposed replacement name. */
    readonly name: string;
    /** Indicates whether the captured edits can currently be applied. */
    readonly canApply: boolean;
    /** Read a bounded slice of the proposed workspace edit for review. */
    readonly readEdits: (first: number, end: number) => LspEditNotes | undefined;
    /** Apply the reviewed edits if their targets are still current. */
    readonly apply: () => Outcome<readonly ChangedDocument[], "read-only" | "no-change">;
}
export interface RenameSnapshot {
    readonly status: "idle" | "pending" | "ready" | "expired" | "failed" | "applied" | "disposed";
    readonly message: string;
    readonly preview: RenamePreview | null;
    readonly changes: readonly ChangedDocument[];
}
export interface RenameControllerOptions {
    /** Enable the built-in control or configure its behavior. */
    readonly control?: boolean | RenamePopupOptions;
}
export interface RenameController extends Observable<RenameSnapshot> {
    /** Inspect the proposed edits for a new name. */
    review(name: string): Promise<Outcome<RenamePreview, LanguageRefusal | "empty-name" | "read-only" | "no-change">>;
    /** Apply a new name across the captured project. */
    apply(
        name: string
    ): Promise<Outcome<readonly ChangedDocument[], LanguageRefusal | "empty-name" | "read-only" | "no-change">>;
    /** Discard the rename preview and cancel any outstanding request. */
    cancel(): void;
    dispose(): void;
}
type Job = {
    source: CapturedViewRequest;
    project: ReturnType<typeof retainEditProject>;
    client: LspRenameClient;
    invalid: boolean;
    edit?: LspWorkspaceEdit;
    review?: LspWorkspaceEdit;
};
const idle: RenameSnapshot = Object.freeze({ status: "idle", message: "", preview: null, changes: emptyList });

/** Apply or review a rename at the captured caret across its project. */
export function mountRename(
    editor: TextEditor,
    owner: LspDocumentOwner,
    options: RenameControllerOptions & LanguageServices
): RenameController {
    const { workspace, view } = editor;
    const {
        scope,
        state: cell,
        signal,
        active,
        available,
        capture,
        release,
        expire,
        mount
    } = languageReview<Job, RenameSnapshot>(
        editor,
        "Rename",
        idle,
        options.onError,
        (status) =>
            publish({ status, ...(status === "expired" && { message: "The captured source or target changed." }) }),
        releaseDocumentJob
    );
    const publish = (patch: Partial<RenameSnapshot>) => scope.publish(cell, Object.freeze({ ...idle, ...patch }));
    function current(j: Job) {
        return active.job === j && !j.invalid && j.source.isCurrent() && (!j.edit || j.edit.isCurrent());
    }
    function reportFailure(error: unknown) {
        release();
        publish({ status: "failed", message: asError(error, "Rename failed.").message });
        return failed(error);
    }
    function refusalMessage(hasChanges: boolean) {
        return hasChanges ? "A rename target is read-only or locked." : "No edits for this name.";
    }
    function apply(
        j: Job,
        hasChanges: boolean,
        canApply = true
    ): Outcome<readonly ChangedDocument[], "read-only" | "no-change"> {
        try {
            const edit = j.edit;
            if (!edit || !current(j)) {
                expire(j);
                return stale;
            }
            if (!canApply || !hasChanges || !writableEdit(editor, edit)) {
                if (!cell.get().preview) {
                    release();
                    publish({ message: refusalMessage(hasChanges) });
                }
                return refused(hasChanges ? "read-only" : "no-change");
            }
            let changes: Changes = emptyList;
            if (
                !j.source.commit(() => {
                    const changed = applyLspWorkspaceEdit(workspace, edit, {
                        origin: "host",
                        requiredOrigins: ["human"],
                        source: "rename",
                        historyKind: "refactor",
                        view
                    });
                    changes = Object.freeze(changed.map(changedDocument));
                    return true;
                })
            ) {
                expire(j);
                return stale;
            }
            release();
            publish({ status: "applied", message: "Rename applied.", changes });
            return done(changes);
        } catch (error) {
            return active.job === j ? reportFailure(error) : stale;
        }
    }
    function makePreview(name: string, hasChanges: boolean, canApply: boolean): RenamePreview {
        // A retained button keeps the identity of its preview, never the project's old buffers.
        const preview: RenamePreview = Object.freeze<RenamePreview>({
            name,
            canApply,
            readEdits(first, end) {
                const j = active.job;
                if (cell.get().preview !== preview || !j?.review || !current(j)) return;
                return j.project.readEdits(j.review, first, end);
            },
            apply() {
                scope.assertWritable();
                const j = active.job;
                return j && cell.get().preview === preview ? apply(j, hasChanges, canApply) : stale;
            }
        });
        return preview;
    }
    async function prepare(
        name: string,
        review: boolean
    ): Promise<
        Outcome<RenamePreview | readonly ChangedDocument[], LanguageRefusal | "empty-name" | "read-only" | "no-change">
    > {
        if (signal.aborted) return stale;
        const refusal = owner.refusal(renameMethod);
        if (refusal) return refusal;
        release();
        if (!name.length) {
            publish({ message: "Enter a new name." });
            return refused("empty-name");
        }
        let source: Job["source"] | undefined;
        let pending: Job | undefined;
        try {
            source = capture();
            if (!source) {
                publish({ status: "expired", message: "Finish pending input before requesting a rename." });
                return viewUnavailable;
            }
            const client = renameClient(owner);
            const j: Job = {
                source,
                client,
                project: retainEditProject(editor, available, () => expire(j)),
                invalid: false
            };
            active.job = pending = j;
            j.project.capture(source.document, options.documents?.());
            onAbort(source.signal, () => expire(j));
            const offset = source.selectionSet.ranges[source.selectionSet.primary]!.head;
            publish({ status: "pending", message: "Requesting rename…" });
            const edit = await client.run({
                document: source.document,
                project: [...j.project.documents.values()],
                offset,
                newName: name
            }).result;
            j.edit = edit;
            if (!current(j)) {
                expire(j);
                return stale;
            }
            j.project.includeEdit(edit);
            if (!review) {
                return apply(
                    j,
                    edit.documents.some(({ target, edits }) =>
                        edits.some((change) => changesText(target.document.buffer, change))
                    )
                );
            }
            const documents = edit.documents.map(({ target, edits }) => ({
                target,
                edits: changedTextEdits(target.document.buffer, edits)
            }));
            j.review = { ...edit, documents };
            const hasChanges = documents.some((part) => part.edits.length);
            const canApply = hasChanges && writableEdit(editor, edit);
            const preview = makePreview(name, hasChanges, canApply);
            publish({
                status: "ready",
                preview,
                message: canApply ? "Review the rename." : refusalMessage(hasChanges)
            });
            return done(preview);
        } catch (error) {
            if (pending && pending !== active.job) return stale;
            if (pending) {
                try {
                    if (isStaleRequest(error) || !current(pending)) {
                        expire(pending);
                        return stale;
                    }
                } catch (captureError) {
                    error = captureError;
                }
            }
            if (!pending) source?.cancel();
            return reportFailure(error);
        }
    }
    let hidePopup: (() => void) | undefined;
    function request(
        name: string,
        review: true
    ): Promise<Outcome<RenamePreview, LanguageRefusal | "empty-name" | "read-only" | "no-change">>;
    function request(
        name: string,
        review: false
    ): Promise<Outcome<readonly ChangedDocument[], LanguageRefusal | "empty-name" | "read-only" | "no-change">>;
    function request(name: string, review: boolean) {
        scope.assertWritable();
        hidePopup?.();
        return prepare(name, review);
    }
    const stop = owner.provider.subscribe(() => {
        const j = active.job;
        if (j?.edit && !j.edit.isCurrent()) expire(j);
    });
    const controls = mount(stop);
    try {
        if (options.control) {
            hidePopup = mountRenamePopup(
                editor,
                owner,
                {
                    ...controls,
                    submit: async (name, review) => (await prepare(name, review)).status === "done"
                },
                capture,
                signal,
                options.control === true ? {} : options.control
            );
        }
        return Object.freeze({
            ...controls,
            review: (name: string) => request(name, true),
            apply: (name: string) => request(name, false),
            cancel: function cancel() {
                const captured = active.job;
                if (
                    scope.deferCancel(() => {
                        if (active.job === captured) cancel();
                    })
                )
                    return;
                hidePopup?.();
                controls.cancel();
            }
        });
    } catch (error) {
        controls.dispose();
        throw error;
    }
}
