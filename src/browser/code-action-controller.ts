import { selectionBounds } from "../core/selections.ts";
import type { LanguageRefusal, LanguageServices } from "./editor-language.ts";
import { codeActionMethod } from "../protocol/lsp-methods.ts";
import { isEditorIdle } from "./captured-view.ts";
import { onAbort } from "./listen.ts";
import { emptyList } from "../core/empty-list.ts";
import { languageReview } from "./language-review.ts";
import type { Observable } from "../core/observable.ts";
import { viewUnavailable, readOnlyRefusal, done, failed, refused, stale, type Outcome } from "../core/outcome.ts";
import type { DocumentId } from "../core/workspace.ts";
import { actionClient, type LspActionResult } from "../protocol/lsp-actions.ts";
import type { LspDocumentOwner } from "../protocol/lsp-client.ts";
import { asError, isStaleRequest } from "../protocol/wire.ts";
import type { LspCodeAction } from "../protocol/lsp-code-actions.ts";
import type { LspCommandPolicy, LspEditNotes } from "../protocol/index.ts";
import {
    captureEditCommand,
    commandTransaction,
    type CapturedCommand,
    type ChangedDocument,
    type CommandEditReviewer
} from "./language-command.ts";
import { writableEdit } from "./edit-project.ts";
import type { TextEditor } from "./text-editor.ts";

import { mountCodeActionPopup, type CodeActionPopupOptions } from "./code-action-popup.ts";

export type CodeActionRefusal = "read-only" | "disabled" | "command-unavailable" | "declined";
type Changes = readonly ChangedDocument[];
type SelectionResult = Outcome<CodeActionPreview | Changes, CodeActionRefusal>;
export interface CodeActionChoice {
    /** Zero-based index in the captured result list. */
    readonly index: number;
    /** Label supplied by the server for this action. */
    readonly title: string;
    /** Optional LSP category for the action. */
    readonly kind: string | null;
    /** Indicates that the server recommends this action. */
    readonly preferred: boolean;
    /** Server or host explanation for a disabled action, when present. */
    readonly disabled: string | null;
    /** Indicates that more action data must be fetched before applying it. */
    readonly needsResolve: boolean;
    /** Resolve this action and inspect its edits before approving it. */
    readonly review: () => Promise<Outcome<CodeActionPreview, CodeActionRefusal>>;
    /** Resolve and apply this action. */
    readonly apply: () => Promise<Outcome<readonly ChangedDocument[], CodeActionRefusal>>;
}
export interface CodeActionPreview {
    /** Label of the action being reviewed. */
    readonly title: string;
    /** Server command associated with the reviewed action, when present. */
    readonly command: string | null;
    /** Server or host explanation for a disabled action, when present. */
    readonly disabled: string | null;
    /** Indicates whether the captured edits can currently be applied. */
    readonly canApply: boolean;
    /** Read a bounded slice of the proposed workspace edit for review. */
    readonly readEdits: (first: number, end: number) => LspEditNotes | undefined;
    /** Apply the reviewed edits if their targets are still current. */
    readonly apply: () => Promise<Outcome<readonly ChangedDocument[], CodeActionRefusal>>;
}
export interface CodeActionSnapshot {
    readonly status:
        | "idle"
        | "pending"
        | "ready"
        | "resolving"
        | "executing"
        | "expired"
        | "failed"
        | "applied"
        | "executed"
        | "disposed";
    readonly message: string;
    readonly choices: readonly CodeActionChoice[];
    readonly choice: number | null;
    readonly preview: CodeActionPreview | null;
    readonly changes: readonly ChangedDocument[];
}
export interface CodeActionControllerOptions {
    /** Request actions when the caret rests. Enabled with the built-in control by default. */
    readonly hint?: boolean;
    /** Enable the built-in control or configure its behavior. */
    readonly control?: boolean | CodeActionPopupOptions;
    /** Decide which server commands this attachment may execute. */
    readonly commandPolicy?: LspCommandPolicy;
}

type Job = {
    hint?: ReturnType<CodeActionController["request"]>;
    capture: CapturedCommand;
    timer?: number;
    invalid: boolean;
    batch?: LspActionResult;
    selection?: LspCodeAction;
    failure?: ReturnType<typeof failed>;
    changes?: Map<DocumentId, ChangedDocument>;
    resolving?: { index: number; finish: (resolved?: LspCodeAction) => void };
};
function afterEdits(reason: string, count?: number) {
    return count ? reason + " Earlier edits remain applied and undoable." : reason;
}
const empty: CodeActionSnapshot = Object.freeze({
    status: "idle",
    message: "",
    choices: emptyList,
    choice: null,
    preview: null,
    changes: emptyList
});
export interface CodeActionController extends Observable<CodeActionSnapshot> {
    /** Request fixes for the current range and diagnostics. */
    readonly request: () => Promise<Outcome<readonly CodeActionChoice[], LanguageRefusal | "read-only">>;
    /** Dismiss the action list and cancel any pending preview. */
    readonly cancel: () => void;
    readonly dispose: () => void;
}

/** Resolve and apply each choice against the editor that requested it. */
export function mountCodeActions(
    editor: TextEditor,
    owner: LspDocumentOwner,
    options: CodeActionControllerOptions & LanguageServices,
    reviewEdit?: CommandEditReviewer
): CodeActionController {
    const { view } = editor,
        win = editor.element.ownerDocument.defaultView!;
    const client = actionClient(owner, options);
    const {
        scope,
        state: cell,
        signal,
        active,
        release,
        expire,
        mount
    } = languageReview<Job, CodeActionSnapshot>(
        editor,
        "Code action",
        empty,
        options.onError,
        (status, previous) => {
            const count = previous?.changes?.size;
            const message =
                status === "expired"
                    ? afterEdits("The captured source or provider changed.", count)
                    : status === "idle" && count
                      ? afterEdits("Action command cancelled.", count)
                      : "";
            result(status, message, previous);
        },
        (previous) => {
            win.clearTimeout(previous.timer);
            previous.resolving?.finish();
            previous.capture.dispose();
            client.cancel();
        }
    );
    const canList = () => !editor.getSnapshot().readOnly;
    const publish = (state: CodeActionSnapshot) => scope.publish(cell, Object.freeze(state));
    function current(j: Job): boolean {
        return (
            active.job === j &&
            !j.invalid &&
            j.capture.current() &&
            (!j.batch || (j.changes ? j.batch.commandCurrent() : j.batch.isCurrent()))
        );
    }
    function result(status: CodeActionSnapshot["status"], message: string, previous?: Job) {
        const changes = previous?.changes ? Object.freeze([...previous.changes.values()]) : emptyList;
        publish({ ...empty, status, changes, message });
        return changes;
    }
    function finish(status: CodeActionSnapshot["status"], message: string) {
        return result(status, message, release());
    }
    const requestFailed = (j: Job | undefined, error: unknown): Outcome<never> => {
        if (j?.failure) return j.failure;
        if (j) {
            try {
                if (active.job !== j || j.invalid || isStaleRequest(error) || !j.capture.current()) {
                    expire(j);
                    return stale;
                }
            } catch (captureError) {
                error = captureError;
            }
        }
        const outcome = failed(error);
        if (j) j.failure = outcome;
        finish("failed", asError(error).message);
        return outcome;
    };
    const disabled = (batch: LspActionResult, action: LspCodeAction) =>
        action.disabled ??
        (action.command
            ? !reviewEdit || !batch.supports(action.command)
                ? "This command is unavailable."
                : null
            : !action.resolve && !action.edit?.documents.some((part) => part.edits.length)
              ? "The provider returned no text changes."
              : null);
    async function apply(
        j: Job | undefined,
        index: number,
        preview: CodeActionPreview | null
    ): Promise<Outcome<Changes, CodeActionRefusal>> {
        scope.assertWritable();
        const action = j?.selection,
            batch = j?.batch,
            state = cell.get();
        if (state.status !== "ready" || state.choice !== index || state.preview !== preview) return stale;
        if (!j || !action || !batch || !current(j)) return stale;
        if (editor.getSnapshot().readOnly) return readOnlyRefusal;
        if (disabled(batch, action) !== null) return refused("disabled");
        if (!writableEdit(editor, action.edit)) return readOnlyRefusal;
        if (action.command && !client.getSnapshot().commandAvailable) {
            publish({ ...cell.get(), message: "Another command is active. Try again." });
            return refused("command-unavailable");
        }
        const transaction = commandTransaction(
            editor,
            j.capture,
            () => current(j),
            reviewEdit,
            !!action.command,
            scope,
            "code-action"
        );
        const changed = (j.changes = transaction.changes);
        let message = "Applied the edits.";
        let failure: Outcome<never, CodeActionRefusal> | undefined;
        try {
            if (action.command) {
                j.timer = win.setTimeout(() => expire(j), 120000);
                publish({ ...empty, status: "executing", message: "Executing the action." });
                const receipt = await batch.execute(action, {
                    ...transaction.scope,
                    prepare: () => {
                        if (action.edit) transaction.write(action.edit);
                    }
                });
                if (!current(j)) {
                    expire(j);
                    return stale;
                }
                if (receipt.decision?.applied === false) {
                    message = receipt.decision.failureReason ?? "Provider edits declined.";
                    failure = refused(message === "read-only" ? "read-only" : "declined");
                } else message = typeof receipt.value === "string" ? receipt.value : "Command completed.";
            } else if (action.edit) transaction.write(action.edit);
        } catch (error) {
            if (active.job !== j || j.invalid) return stale;
            message = asError(error).message;
            failure = isStaleRequest(error) ? stale : failed(error);
        }
        const status = failure ? "failed" : !action.command || changed.size ? "applied" : "executed";
        const changes = finish(status, failure ? afterEdits(message, changed.size) : message);
        if (!failure && !action.command && editor.element.isConnected && editor.getSnapshot().focused) {
            editor.viewport.revealOffset(view.getSnapshot().selection.head);
        }
        return failure ?? done(changes);
    }
    function makePreview(
        index: number,
        title: string,
        command: string | null,
        reason: string | null
    ): CodeActionPreview {
        const preview: CodeActionPreview = Object.freeze<CodeActionPreview>({
            title,
            command,
            disabled: reason,
            canApply: reason === null,
            readEdits: (first, end) => {
                const j = active.job;
                if (cell.get().preview !== preview || !j || !current(j)) return;
                return j.capture.project.readEdits(j.selection!.edit, first, end);
            },
            apply: () => apply(active.job, index, preview).catch(failed)
        });
        return preview;
    }
    async function present(j: Job, index: number, action: LspCodeAction, review: boolean): Promise<SelectionResult> {
        if (!current(j)) return stale;
        j.selection = action;
        const reason =
            disabled(j.batch!, action) ??
            (!editor.getSnapshot().readOnly && writableEdit(editor, action.edit)
                ? null
                : "This action would edit a read-only or locked file.");
        const preview = review ? makePreview(index, action.title, action.command?.command ?? null, reason) : null;
        publish({
            ...cell.get(),
            status: "ready",
            choice: index,
            preview,
            message: reason ?? (review ? "Review the action before applying it." : "")
        });
        if (!preview) return apply(j, index, null);
        return cell.get().preview === preview ? done(preview) : stale;
    }
    function choose(
        source: AbortSignal,
        index: number,
        review: true
    ): Promise<Outcome<CodeActionPreview, CodeActionRefusal>>;
    function choose(source: AbortSignal, index: number, review: false): Promise<Outcome<Changes, CodeActionRefusal>>;
    async function choose(source: AbortSignal, index: number, review: boolean): Promise<SelectionResult> {
        scope.assertWritable();
        const j = active.job,
            batch = j?.batch,
            action = batch?.actions[index];
        const status = cell.get().status;
        if (
            !j ||
            j.capture.first.signal !== source ||
            !batch ||
            !action ||
            !current(j) ||
            (status !== "ready" && status !== "resolving")
        )
            return stale;
        const previous = j.resolving;
        previous?.finish();
        if (previous?.index !== index) {
            delete j.resolving;
            batch.cancelResolve();
        }
        if (!action.resolve) return present(j, index, action, review);
        return new Promise<SelectionResult>((settle) => {
            const finish = (resolved?: LspCodeAction) =>
                settle(resolved ? present(j, index, resolved, review) : (j.failure ?? stale));
            if (j.resolving) {
                j.resolving.finish = finish;
                return;
            }
            const choice = (j.resolving = { index, finish });
            publish({
                ...cell.get(),
                status: "resolving",
                choice: index,
                preview: null,
                message: "Resolving the selected action."
            });
            void batch
                .resolve(action)
                .then((resolved) => {
                    if (active.job !== j || j.resolving !== choice) return;
                    if (!current(j)) {
                        expire(j);
                        return;
                    }
                    if (resolved.edit) j.capture.project.includeEdit(resolved.edit);
                    delete j.resolving;
                    choice.finish(resolved);
                })
                .catch((error) => {
                    if (active.job === j && j.resolving === choice) requestFailed(j, error);
                });
        });
    }
    async function request(): Promise<Outcome<readonly CodeActionChoice[], LanguageRefusal | "read-only">> {
        if (signal.aborted) return stale;
        scope.assertWritable();
        if (!canList()) return readOnlyRefusal;
        const refusal = owner.refusal(codeActionMethod);
        if (refusal) return refusal;
        cancel();
        let pending: Job | undefined;
        try {
            const capture = captureEditCommand(editor, options, () => {
                if (pending) expire(pending);
            });
            if (!capture) {
                publish({
                    ...empty,
                    status: "expired",
                    message: "Finish the current editor operation before requesting actions."
                });
                return viewUnavailable;
            }
            const source = capture.first.signal;
            const j: Job = { capture, invalid: false };
            active.job = pending = j;
            capture.collectDocuments();
            const { document, selectionSet } = capture.first;
            const range = selectionSet.ranges[selectionSet.primary]!;
            publish({ ...empty, status: "pending", message: "Requesting code actions." });
            const batch = await client.run({
                document,
                project: [...j.capture.project.documents.values()],
                ...selectionBounds(range)
            }).result;
            j.batch = batch;
            if (!current(j)) {
                expire(j);
                return stale;
            }
            for (const action of batch.actions) if (action.edit) j.capture.project.includeEdit(action.edit);
            const choices = Object.freeze(
                batch.actions.map((action, index) =>
                    Object.freeze({
                        index,
                        title: action.title,
                        kind: action.kind,
                        preferred: action.preferred,
                        disabled: disabled(batch, action),
                        needsResolve: action.resolve !== null,
                        review: () => choose(source, index, true).catch(failed),
                        apply: () => choose(source, index, false).catch(failed)
                    })
                )
            );
            const available = choices.some((choice) => choice.disabled === null);
            publish({
                ...empty,
                status: "ready",
                choices,
                message: available ? "Choose an action." : "No available actions for this range."
            });
            return done(choices);
        } catch (error) {
            return requestFailed(pending, error);
        }
    }
    const stopClient = client.subscribe(() => {
        if (active.job?.batch && (active.job.resolving ? client.getSnapshot().phase !== "ready" : !current(active.job)))
            expire(active.job);
    });
    const { cancel, dispose, ...observable } = mount(() => {
        stopClient();
        client.dispose();
    });
    const controller = Object.freeze({ ...observable, request, cancel, dispose });
    const canRequest = () => canList() && !owner.refusal(codeActionMethod);
    try {
        if (options.hint ?? options.control) {
            const metadata = editor.workspace.resource(view.documentId).metadata;
            let timer: number | undefined;
            let position: ReturnType<typeof view.getSnapshot> | undefined;
            function schedule() {
                const eligible = isEditorIdle(editor) && !metadata.getSnapshot().inputPending && canRequest();
                const next = eligible ? view.getSnapshot() : undefined;
                if (position === next && (timer === undefined || editor.getSnapshot().focused)) return;
                win.clearTimeout(timer);
                timer = undefined;
                if (active.job?.hint && position !== next) expire(active.job);
                position = undefined;
                if (next && editor.getSnapshot().focused) {
                    position = next;
                    timer = win.setTimeout(() => {
                        timer = undefined;
                        if (next !== position || signal.aborted || active.job || !canRequest()) return;
                        startHint();
                    }, 150);
                }
            }
            for (const source of [view, editor, metadata, owner.provider]) onAbort(signal, source.subscribe(schedule));
            onAbort(signal, () => win.clearTimeout(timer));
            schedule();
        }
        function startHint() {
            const reply = request();
            if (active.job) active.job.hint = reply;
        }
        if (options.control)
            mountCodeActionPopup(
                editor,
                owner,
                controller,
                signal,
                options.control === true ? {} : options.control,
                canRequest,
                options.hint === false
                    ? undefined
                    : (adopt) => {
                          const job = active.job;
                          if (!job || job.invalid) return;
                          const reply = job.hint;
                          if (adopt) delete job.hint;
                          return reply;
                      }
            );
        return controller;
    } catch (error) {
        dispose();
        throw error;
    }
}
