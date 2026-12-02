import type { LanguageServices } from "./editor-language.ts";
import { onAbort } from "./listen.ts";
import { emptyList } from "../core/empty-list.ts";
import { Store, type Observable, type NotificationScope } from "../core/observable.ts";
import { viewUnavailable, readOnlyRefusal, done, failed, refused, stale, type Outcome } from "../core/outcome.ts";
import type { DocumentId, DocumentSnapshot } from "../core/workspace.ts";
import { applyLspWorkspaceEdit } from "../protocol/lsp-workspace-edit.ts";
import { commandRunner, type LspCommandScope } from "../protocol/lsp-command.ts";
import type { LspDocumentOwner } from "../protocol/lsp-client.ts";
import type { LspApplyEdit, LspWorkspaceEdit } from "../protocol/lsp-features.ts";
import type { LspDocument, LspRequestContext } from "../protocol/lsp-session.ts";
import { isStaleRequest, throwStaleRequest, type JsonValue } from "../protocol/wire.ts";
import { captureRequest, isEditorIdle } from "./captured-view.ts";
import { retainEditProject, writableEdit } from "./edit-project.ts";
import type { TextEditor } from "./text-editor.ts";

export interface ChangedDocument {
    readonly documentId: DocumentId;
    readonly title: string;
}

export function changedDocument(doc: DocumentSnapshot): ChangedDocument {
    return Object.freeze({ documentId: doc.documentId, title: doc.title });
}

export type CommandEditReviewer = (request: LspApplyEdit, context: LspRequestContext) => boolean | Promise<boolean>;
export interface ServerCommands extends Observable<readonly ChangedDocument[]> {
    /** Execute an authorized command against the captured project. */
    readonly run: (
        name: string,
        args?: readonly JsonValue[]
    ) => Promise<
        Outcome<readonly ChangedDocument[], "read-only" | "command-unavailable" | "view-unavailable" | "declined">
    >;
    /** Cancel the active command and its pending approval. */
    readonly cancel: () => void;
    readonly dispose: () => void;
}

/** Retain the requesting view and its exact edit targets until the caller releases the operation. */
export function captureEditCommand(
    editor: TextEditor,
    options: LanguageServices,
    expire: () => void,
    selectionBound = true
) {
    const available = () => isEditorIdle(editor);
    const capture = () => captureRequest(editor, { available }, selectionBound);
    const first = capture();
    if (!first) return;
    let source = first;
    let valid = true;
    function invalidate() {
        if (!valid) return;
        valid = false;
        expire();
    }
    function watch(next: typeof source) {
        source = next;
        onAbort(next.signal, () => {
            if (source === next) invalidate();
        });
    }
    const project = retainEditProject(editor, available, invalidate);
    function dispose() {
        valid = false;
        project.dispose();
        source.cancel();
    }
    watch(first);
    return {
        first,
        project,
        dispose,
        collectDocuments() {
            project.capture(first.document, options.documents?.());
        },
        current() {
            return valid && source.isCurrent();
        },
        renew() {
            const previous = source;
            const next = capture();
            if (next) watch(next);
            else invalidate();
            previous.cancel();
        }
    };
}

export type CapturedCommand = NonNullable<ReturnType<typeof captureEditCommand>>;

export function commandTransaction(
    editor: TextEditor,
    captured: CapturedCommand,
    isCurrent: () => boolean,
    reviewEdit: CommandEditReviewer | undefined,
    renew: boolean,
    notifications: NotificationScope,
    source: "code-action" | "server-command",
    changed?: (changes: readonly ChangedDocument[]) => void
) {
    const { workspace, view } = editor;
    const changes = new Map<DocumentId, ChangedDocument>();
    function write(edit: LspWorkspaceEdit) {
        if (!isCurrent() || !writableEdit(editor, edit)) throwStaleRequest();
        notifications.batch(() => {
            const documents = applyLspWorkspaceEdit(workspace, edit, {
                origin: "host",
                requiredOrigins: ["human"],
                source,
                historyKind: "refactor",
                view
            });
            for (const doc of documents) {
                captured.project.documents.set(doc.documentId, doc);
                changes.set(doc.documentId, changedDocument(doc));
            }
            if (renew && documents.some((doc) => doc.documentId === view.documentId)) captured.renew();
            if (documents.length) changed?.(Object.freeze([...changes.values()]));
        });
    }
    const scope: LspCommandScope = {
        isCurrent,
        snapshots: () => [...captured.project.documents.values()],
        async review(request, context) {
            captured.project.includeEdit(request.edit);
            if (!reviewEdit || !context.isCurrent()) return { applied: false };
            if (!writableEdit(editor, request.edit)) return { applied: false, failureReason: "read-only" };
            let stop!: () => void;
            const cancelled = new Promise<boolean>((resolve) => {
                stop = context.onCancel(() => resolve(false));
            });
            try {
                if (!(await Promise.race([reviewEdit(request, context), cancelled])) || !context.isCurrent()) {
                    return { applied: false };
                }
                write(request.edit);
                return { applied: true };
            } finally {
                stop();
            }
        }
    };
    return { write, changes, scope };
}

export function mountLanguageCommands(
    editor: TextEditor,
    owner: LspDocumentOwner,
    options: LanguageServices,
    reviewEdit?: CommandEditReviewer
): ServerCommands {
    const events = new AbortController();
    const scope = editor.workspace.createNotificationScope(options.onError);
    const changes = new Store<readonly ChangedDocument[]>(emptyList, scope);
    const publish = (next: readonly ChangedDocument[]) => scope.publish(changes, next);
    let active: CapturedCommand | undefined;
    let bindings: ReadonlyMap<string, LspDocument> = new Map();
    const runner = commandRunner(
        owner.scope,
        undefined,
        (snapshots) => (bindings = owner.replace(bindings, snapshots)),
        owner.prepare
    );
    function cancel() {
        const captured = active;
        if (
            !captured ||
            scope.deferCancel(() => {
                if (active === captured) cancel();
            })
        )
            return;
        active = undefined;
        runner.cancel();
        captured.dispose();
        owner.release(bindings);
        bindings = new Map();
    }
    async function run(
        name: string,
        args: readonly JsonValue[] = []
    ): Promise<
        Outcome<readonly ChangedDocument[], "read-only" | "command-unavailable" | "view-unavailable" | "declined">
    > {
        if (events.signal.aborted) return stale;
        if (editor.getSnapshot().readOnly) return readOnlyRefusal;
        if (active || !owner.scope.getSnapshot().commandAvailable || !owner.scope.commandNames().includes(name)) {
            return refused("command-unavailable");
        }
        let captured: CapturedCommand | undefined;
        try {
            captured = captureEditCommand(
                editor,
                options,
                () =>
                    queueMicrotask(() => {
                        if (captured && active === captured) cancel();
                    }),
                false
            );
            if (!captured) return viewUnavailable;
            active = captured;
            captured.collectDocuments();
            publish(emptyList);
            const transaction = commandTransaction(
                editor,
                captured,
                captured.current,
                reviewEdit,
                true,
                scope,
                "server-command",
                publish
            );
            const receipt = await runner.run(name, args, transaction.scope);
            if (!captured.current()) return stale;
            if (receipt.decision?.applied === false)
                return refused(receipt.decision.failureReason === "read-only" ? "read-only" : "declined");
            return done(changes.get());
        } catch (error) {
            return (captured && captured !== active) || isStaleRequest(error) ? stale : failed(error);
        } finally {
            if (captured && active === captured) cancel();
        }
    }
    editor.onEditIntent(cancel, events.signal);
    return Object.freeze({
        ...changes.observable,
        run,
        cancel,
        dispose: function dispose() {
            if (events.signal.aborted || scope.deferCleanup(dispose)) return;
            changes.close("Command controller", () => {
                events.abort();
                cancel();
                runner.dispose();
            });
        }
    });
}
