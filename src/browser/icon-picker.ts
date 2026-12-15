import { isOffsetRange } from "../core/bounds.ts";
import { mapReplacementSelections } from "../core/selections.ts";
import type { DocumentSnapshot } from "../core/workspace.ts";
import { mountAnchoredOverlay } from "./anchored-overlay.ts";
import { captureViewRequest, isEditorIdle, requireLanguageView } from "./captured-view.ts";
import { builtinKeyPriority } from "./command-registry.ts";
import { editorElement } from "./editor-element.ts";
import { iconGrid } from "./icon-grid.ts";
import { listenForPreview, onAbort } from "./listen.ts";
import type { TextEditor } from "./text-editor.ts";
import type { InlineDecoration } from "./viewport.ts";

export interface IconChoice {
    /** Unique within the list. Include everything that changes the picture. */
    readonly key: string;
    /** Searchable name shown to the author. */
    readonly label: string;
    /** Exact source text to insert in the target range. */
    readonly text: string;
}

/** One independently selectable part of a complete icon. */
export interface IconPart {
    /** Name of the part selector. */
    readonly label: string;
    /** Valid complete choices given the selected preview key, or undefined for a missing value. */
    readonly choices: (selected: string | undefined) => readonly IconChoice[];
}

export interface IconTarget {
    /** Absolute UTF-16 replacement offsets, including an empty range for a missing value. */
    readonly from: number;
    readonly to: number;
    /** Preview key of the current value. Omit for partial or unknown values. */
    readonly current?: string | undefined;
    /** Resolve valid alternatives for this snapshot only when the picker opens. */
    readonly choices: () => readonly IconChoice[] | { readonly parts: readonly IconPart[] };
}

export interface IconProvider {
    /** Return targets in a visible fragment. For a point query, include either edge of a value. */
    readonly targets: (document: DocumentSnapshot, from: number, to: number) => readonly IconTarget[];
    /** Paint one 64 by 64 canvas. Its signal aborts when this preview leaves the view. */
    readonly draw: (key: string, canvas: HTMLCanvasElement, signal: AbortSignal) => void | Promise<void>;
}

export interface IconPicker {
    /** Cancel any choice and rediscover previews after an external catalog change. */
    readonly refresh: () => void;
    /** Remove the command, previews and any open picker. */
    readonly dispose: () => void;
}

/** Add local inline previews and a searchable icon chooser to one pane. */
export function attachIconPicker(editor: TextEditor, provider: IconProvider): IconPicker {
    requireLanguageView(editor);
    const { workspace, view, viewport, element } = editor;
    const owner = element.ownerDocument;
    const scope = workspace.createNotificationScope();
    const events = new AbortController();
    const { signal } = events;
    let close: (() => void) | undefined;

    function preview(key: string) {
        const canvas = owner.createElement("canvas");
        canvas.width = canvas.height = 64;
        const lifetime = new AbortController();
        const fail = (error: unknown) => {
            if (lifetime.signal.aborted) return;
            canvas.classList.add("st-icon-error");
            scope.report(error);
        };
        try {
            provider.draw(key, canvas, lifetime.signal)?.catch(fail);
        } catch (error) {
            fail(error);
        }
        return {
            canvas,
            dispose() {
                lifetime.abort();
                canvas.remove();
            }
        };
    }

    function at(document: DocumentSnapshot, offset: number) {
        return provider
            .targets(document, offset, offset)
            .find(({ from, to }) => from <= offset && offset <= to && isOffsetRange(from, to, document.buffer.length));
    }

    function open(offset: number, clicked?: IconTarget) {
        close?.();
        const capture = captureViewRequest(editor, { available: () => !signal.aborted && isEditorIdle(editor) });
        if (!capture) return false;
        const { document, selectionSet } = capture;
        try {
            const target = clicked ?? at(document, offset);
            const catalog = target?.choices();
            if (!target || !catalog || !capture.isCurrent()) {
                capture.cancel();
                return false;
            }
            const { from, to, current } = target;
            const parts = "parts" in catalog ? catalog.parts : [];
            const choices = "parts" in catalog ? (parts[0]?.choices(current) ?? []) : catalog;
            if (!capture.isCurrent()) return false;
            const panel = editorElement(owner, "div", "icon-picker");
            const overlay = mountAnchoredOverlay(editor, panel, {
                transient: true,
                dismissOn: ["focus-leave", "outside-pointerdown"],
                onHide: () => capture.cancel()
            });
            const { metadata } = workspace.resource(document.documentId);
            const notice = owner.createElement("div");
            notice.setAttribute("role", "status");
            notice.textContent = "Finish input in another pane before applying this icon.";
            notice.hidden = true;
            panel.append(notice);
            onAbort(
                capture.signal,
                metadata.subscribe(() => {
                    if (!metadata.getSnapshot().inputPending) notice.hidden = true;
                })
            );
            const finish = (choice?: IconChoice) => {
                if (!capture.isCurrent()) return;
                if (choice) {
                    if (editor.getSnapshot().readOnly) return;
                    // Committing consumes the capture, even if a different pane owns pending input.
                    if (metadata.getSnapshot().inputPending) {
                        notice.hidden = false;
                        grid.input.focus({ preventScroll: true });
                        return;
                    }
                    const edits = [{ from, to, insert: choice.text }];
                    capture.commit(() => {
                        const result = workspace.edit({
                            documentId: document.documentId,
                            expectedRevision: document.revision,
                            view,
                            edits,
                            origin: "human",
                            source: "icon-picker",
                            kind: "refactor",
                            selectionSet: mapReplacementSelections(document.buffer.length, selectionSet, edits)
                        });
                        return result.status === "done";
                    });
                } else capture.cancel();
                if (!editor.signal.aborted) editor.focus();
            };
            const grid = iconGrid(panel, {
                choices,
                parts,
                current,
                readOnly: editor.getSnapshot().readOnly,
                preview,
                finish,
                report: (error) => scope.report(error)
            });
            close = capture.cancel;
            onAbort(capture.signal, () => {
                if (close === capture.cancel) close = undefined;
                grid.dispose();
                overlay.dispose();
            });
            // Revealing the caret can schedule a second paint to correct the horizontal offset.
            // Let the overlay finish positioning against that paint before treating it as clipped.
            if (viewport.activity().pending) viewport.flush();
            overlay.show({ revision: document.revision, offset }, grid.input);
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
            id: "icons.pick",
            label: "Pick icon",
            category: "Editing",
            owner: "editor",
            run: () => open(view.getSnapshot().selection.head)
        },
        { keys: ["Alt+i"], priority: builtinKeyPriority.open, signal }
    );

    let targets = new Map<number, IconTarget>();
    const layer = editor.decorations.addProvider({
        order: 35,
        minimap: false,
        provide(line) {
            const document = editor.document();
            const marks: InlineDecoration[] = [];
            for (const target of provider.targets(document, line.from, line.to)) {
                const { from, to, current } = target;
                if (
                    current === undefined ||
                    from < line.from ||
                    from >= line.to ||
                    !isOffsetRange(from, to, document.buffer.length)
                )
                    continue;
                targets.set(from, target);
                marks.push({
                    from,
                    to,
                    className: "st-icon-value",
                    before: "st-icon-mark",
                    properties: { "--st-icon-column": String(from - line.from) }
                });
            }
            return marks;
        }
    });

    // A row can be rebuilt for a selection or move to another offset after an edit.
    // Reconcile by picture and occurrence so neither change reloads its artwork.
    function inlinePreview(key: string) {
        const item = preview(key);
        // Fallback text and SVG titles must never enter the row’s source text or its caret ranges.
        const host = owner.createElement("span");
        host.inert = true;
        item.canvas.style.cssText = "display:block;width:100%;height:100%";
        host.attachShadow({ mode: "open" }).append(item.canvas);
        return {
            host,
            dispose() {
                item.dispose();
                host.remove();
            }
        };
    }
    type Preview = ReturnType<typeof inlinePreview>;
    let live = new Map<string, Preview[]>();
    const rows = viewport.element.querySelector<HTMLElement>(".st-viewport-layer")!;
    const position = (mark: HTMLElement) =>
        Number(mark.closest<HTMLElement>(".st-viewport-row")!.dataset.from) +
        Number(mark.style.getPropertyValue("--st-icon-column"));
    function render() {
        const document = editor.document();
        if (!targets.size || Number(viewport.element.dataset.revision) !== document.revision) return;
        const next = new Map<string, Preview[]>();
        const mounted = new Map<number, IconTarget>();
        // Measure the fixed-size placeholders together, before mounting any canvases.
        // Keep one marker of horizontal overscan in addition to the viewport's extra rows.
        const clip = rows.getBoundingClientRect();
        const nearby: [HTMLElement, string][] = [];
        for (const mark of rows.querySelectorAll<HTMLElement>(".st-icon-mark[data-ornament]")) {
            const offset = position(mark);
            const target = targets.get(offset);
            if (target?.current === undefined) continue;
            mounted.set(offset, target);
            const box = mark.getBoundingClientRect();
            if (clip.width && clip.height && box.right >= clip.left - box.width && box.left <= clip.right + box.width)
                nearby.push([mark, target.current]);
        }
        for (const [mark, key] of nearby) {
            const group = next.get(key) ?? [];
            const item = live.get(key)?.[group.length] ?? inlinePreview(key);
            group.push(item);
            next.set(key, group);
            if (mark.firstChild !== item.host) mark.replaceChildren(item.host);
        }
        for (const [key, items] of live) {
            for (let i = next.get(key)?.length ?? 0; i < items.length; i++) items[i]!.dispose();
        }
        live = next;
        targets = mounted;
    }
    const stop = viewport.onRender(render);
    element.addEventListener(
        "pointerdown",
        (event) => {
            if (close && event.target instanceof Element && !event.target.closest(".st-icon-picker")) close();
        },
        { capture: true, signal }
    );
    listenForPreview(
        element,
        signal,
        (event) => {
            const mark = event.target;
            if (
                !(mark instanceof HTMLElement) ||
                !mark.classList.contains("st-icon-mark") ||
                Number(viewport.element.dataset.revision) !== editor.document().revision
            )
                return;
            return targets.get(position(mark));
        },
        (target) => open(target.from, target)
    );
    function clear() {
        close?.();
        targets.clear();
        for (const group of live.values()) for (const item of group) item.dispose();
        live.clear();
    }
    function dispose() {
        if (signal.aborted) return;
        editor.signal.removeEventListener("abort", dispose);
        events.abort();
        stop();
        clear();
        layer.dispose();
    }
    onAbort(editor.signal, dispose);
    return Object.freeze({
        refresh() {
            if (signal.aborted) return;
            clear();
            layer.invalidate();
        },
        dispose
    });
}
