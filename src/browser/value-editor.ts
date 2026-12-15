import { isOffsetRange } from "../core/bounds.ts";
import { readOnlyRefusal, refused, stale } from "../core/outcome.ts";
import { mapReplacementSelections } from "../core/selections.ts";
import type { DocumentSnapshot, EditResult } from "../core/workspace.ts";
import { mountAnchoredOverlay } from "./anchored-overlay.ts";
import { captureViewRequest, isEditorIdle, requireLanguageView } from "./captured-view.ts";
import { editorElement } from "./editor-element.ts";
import { onAbort } from "./listen.ts";
import type { TextEditor } from "./text-editor.ts";
import { attachValuePreviews } from "./value-previews.ts";

export interface ValueTarget {
    /** Absolute UTF-16 offsets of the text to replace. They can coincide. */
    readonly from: number;
    readonly to: number;
    /** Equal keys share artwork within this attachment. Omit for a value without a preview. */
    readonly previewKey?: string | undefined;
}

export interface ValueEditorSession {
    /** Mount the caller's controls here. Release them when the signal aborts. */
    readonly root: HTMLElement;
    /** Aborts once on every exit, including a successful edit. */
    readonly signal: AbortSignal;
    /** Caret position for a command, or the start of the clicked value. */
    readonly offset: number;
    /** Allow inspection but disable confirmation. */
    readonly readOnly: boolean;
    /** Request initial focus inside the popup, including during asynchronous mounting. */
    readonly focus: (field: HTMLElement) => void;
    /** Replace the captured range once. An input-pending refusal leaves this session open. */
    readonly apply: (text: string) => EditResult;
    /** Close without writing. */
    readonly cancel: () => void;
}

export interface ValueEditorOptions<Fields = unknown> {
    /** Unique command identifier in this pane. */
    readonly id: string;
    /** Command name shown by the host. */
    readonly label: string;
    /** Optional command shortcuts. */
    readonly keys?: readonly string[];
    /** Return values in a visible fragment. For a point query, include both edges of a value. */
    readonly targets: (document: DocumentSnapshot, from: number, to: number) => readonly (ValueTarget & Fields)[];
    /** Called only for visible previews and bounded overscan. The root is inert and isolated from source text. */
    readonly preview?: (key: string, root: ShadowRoot, signal: AbortSignal) => void | Promise<void>;
    /** Build the popup once. Register teardown on the session signal before awaiting work. */
    readonly mount: (target: ValueTarget & Fields, session: ValueEditorSession) => void | Promise<void>;
}

export interface ValueEditor {
    /** Retire the current popup and rediscover previews after an external change. */
    readonly refresh: () => void;
    readonly dispose: () => void;
}

/** Register a host control for one kind of value in a single pane. */
export function attachValueEditor<Fields>(editor: TextEditor, options: ValueEditorOptions<Fields>): ValueEditor {
    requireLanguageView(editor);
    const { workspace, view, viewport, element } = editor;
    const owner = element.ownerDocument;
    const scope = workspace.createNotificationScope();
    const events = new AbortController();
    const { signal } = events;
    let close: (() => void) | undefined;

    function open(offset: number, previewKey?: string) {
        close?.();
        const capture = captureViewRequest(editor, { available: () => !signal.aborted && isEditorIdle(editor) });
        if (!capture) return false;
        const { document, selectionSet } = capture;
        close = capture.cancel;
        onAbort(capture.signal, () => {
            if (close === capture.cancel) close = undefined;
        });
        try {
            // A painted row can survive edits elsewhere. Resolve companions from this capture.
            const target = options
                .targets(document, offset, offset)
                .find(
                    ({ from, to, previewKey: key }) =>
                        isOffsetRange(from, to, document.buffer.length) &&
                        (previewKey === undefined
                            ? from <= offset && offset <= to
                            : from === offset && key === previewKey)
                );
            if (!target || !capture.isCurrent()) {
                capture.cancel();
                return false;
            }
            const { from, to } = target;
            const panel = editorElement(owner, "div", "value-editor");
            const root = owner.createElement("div");
            panel.tabIndex = -1;
            panel.append(root);
            const overlay = mountAnchoredOverlay(editor, panel, {
                transient: true,
                dismissOn: ["focus-leave", "outside-pointerdown"],
                onHide: () => capture.cancel()
            });
            onAbort(capture.signal, overlay.dispose);
            element.addEventListener(
                "pointerdown",
                (event) => {
                    if (!event.composedPath().includes(panel)) capture.cancel();
                },
                { capture: true, signal: capture.signal }
            );

            function restoreFocus() {
                if (!editor.signal.aborted && (!owner.activeElement || owner.activeElement === owner.body))
                    editor.focus();
            }
            const cancel = () => {
                if (!capture.isCurrent()) return;
                capture.cancel();
                restoreFocus();
            };
            panel.onkeydown = (event) => {
                // A child can apply or cancel before this event reaches the overlay's temporary listeners.
                event.stopPropagation();
                if (
                    event.key === "Escape" &&
                    !event.defaultPrevented &&
                    !event.isComposing &&
                    event.keyCode !== 229 &&
                    !event.getModifierState("AltGraph") &&
                    !event.altKey &&
                    !event.ctrlKey &&
                    !event.metaKey &&
                    !event.shiftKey
                ) {
                    event.preventDefault();
                    cancel();
                }
            };
            const apply = (text: string): EditResult => {
                if (!capture.isCurrent()) return stale;
                if (editor.getSnapshot().readOnly) return readOnlyRefusal;
                // Commit consumes the capture. A competing input reservation is retryable.
                if (workspace.resource(document.documentId).metadata.getSnapshot().inputPending)
                    return refused("input-pending");
                const edits = [{ from, to, insert: text }];
                let result: EditResult = stale;
                capture.commit(() => {
                    result = workspace.edit({
                        documentId: document.documentId,
                        expectedRevision: document.revision,
                        view,
                        edits,
                        origin: "human",
                        source: options.id,
                        kind: "refactor",
                        selectionSet: mapReplacementSelections(document.buffer.length, selectionSet, edits)
                    });
                    return result.status === "done";
                });
                restoreFocus();
                return result;
            };
            let initial: HTMLElement = panel;
            const focus = (field: HTMLElement) => {
                if (!capture.isCurrent() || !root.contains(field)) return;
                if (panel.hidden) initial = field;
                else if (panel.matches(":focus-within")) field.focus({ preventScroll: true });
            };
            const loading = options.mount(
                target,
                Object.freeze({
                    root,
                    signal: capture.signal,
                    offset,
                    readOnly: editor.getSnapshot().readOnly,
                    focus,
                    apply,
                    cancel
                })
            );
            loading?.catch((error) => {
                if (!capture.isCurrent()) return;
                cancel();
                scope.report(error);
            });
            if (!capture.isCurrent()) return false;
            // A reveal can need a second paint to correct the horizontal offset.
            if (viewport.activity().pending) viewport.flush();
            overlay.show({ revision: document.revision, offset }, initial);
            if (panel.hidden && !viewport.activity().pending) capture.cancel();
            return true;
        } catch (error) {
            capture.cancel();
            scope.report(error);
            return false;
        }
    }

    editor.commands.register(
        {
            id: options.id,
            label: options.label,
            category: "Editing",
            run: () => open(view.getSnapshot().selection.head)
        },
        { keys: options.keys ?? [], signal }
    );
    const previews = options.preview && attachValuePreviews(editor, options, options.preview, signal, open);
    function dispose() {
        if (signal.aborted) return;
        editor.signal.removeEventListener("abort", dispose);
        events.abort();
        close?.();
        previews?.dispose();
    }
    onAbort(editor.signal, dispose);
    return Object.freeze({
        refresh() {
            if (signal.aborted) return;
            close?.();
            previews?.refresh();
        },
        dispose
    });
}
