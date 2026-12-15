import { isOffsetRange } from "../core/bounds.ts";
import { listenForPreview } from "./listen.ts";
import type { TextEditor } from "./text-editor.ts";
import type { ValueEditorOptions } from "./value-editor.ts";
import type { InlineDecoration } from "./viewport.ts";

export function attachValuePreviews(
    editor: TextEditor,
    { id, targets }: Pick<ValueEditorOptions, "id" | "targets">,
    preview: NonNullable<ValueEditorOptions["preview"]>,
    signal: AbortSignal,
    open: (offset: number, key: string) => void
) {
    const { element, viewport } = editor;
    const scope = editor.workspace.createNotificationScope();
    const provider = encodeURIComponent(id);
    let keys = new Map<number, string>();
    const layer = editor.decorations.addProvider({
        order: 35,
        minimap: false,
        provide(line) {
            const document = editor.document();
            const marks: InlineDecoration[] = [];
            for (const { from, to, previewKey } of targets(document, line.from, line.to)) {
                if (
                    previewKey === undefined ||
                    from < line.from ||
                    from >= line.to ||
                    !isOffsetRange(from, to, document.buffer.length)
                )
                    continue;
                keys.set(from, previewKey);
                marks.push({
                    from,
                    to,
                    className: "st-value",
                    before: "st-value-mark",
                    properties: { "--st-value-column": String(from - line.from), "--st-value-owner": provider }
                });
            }
            return marks;
        }
    });

    function create(key: string) {
        // Fallback text and SVG titles must never enter the row’s source text or its caret ranges.
        const host = element.ownerDocument.createElement("span");
        host.inert = true;
        const root = host.attachShadow({ mode: "open" });
        const lifetime = new AbortController();
        const fail = (error: unknown) => {
            if (!lifetime.signal.aborted) scope.report(error);
        };
        try {
            preview(key, root, lifetime.signal)?.catch(fail);
        } catch (error) {
            fail(error);
        }
        return {
            host,
            dispose() {
                lifetime.abort();
                host.remove();
            }
        };
    }

    // Reconcile by key and occurrence so selection changes and shifted rows can reuse drawings.
    type Preview = ReturnType<typeof create>;
    let live = new Map<string, Preview[]>();
    const rows = viewport.element.querySelector<HTMLElement>(".st-viewport-layer")!;
    const position = (mark: HTMLElement) =>
        Number(mark.closest<HTMLElement>(".st-viewport-row")!.dataset.from) +
        Number(mark.style.getPropertyValue("--st-value-column"));
    const owns = (mark: HTMLElement) => mark.style.getPropertyValue("--st-value-owner") === provider;
    const current = () => Number(viewport.element.dataset.revision) === editor.document().revision;
    const stop = viewport.onRender(() => {
        if (!keys.size || !current()) return;
        const next = new Map<string, Preview[]>();
        const mounted = new Map<number, string>();
        // Measure the fixed-size placeholders together before mounting any previews.
        const clip = rows.getBoundingClientRect();
        const nearby: [HTMLElement, string][] = [];
        for (const mark of rows.querySelectorAll<HTMLElement>(".st-value-mark[data-ornament]")) {
            if (!owns(mark)) continue;
            const offset = position(mark);
            const key = keys.get(offset);
            if (key === undefined) continue;
            mounted.set(offset, key);
            const box = mark.getBoundingClientRect();
            if (clip.width && clip.height && box.right >= clip.left - box.width && box.left <= clip.right + box.width)
                nearby.push([mark, key]);
        }
        for (const [mark, key] of nearby) {
            const group = next.get(key) ?? [];
            const item = live.get(key)?.[group.length] ?? create(key);
            group.push(item);
            next.set(key, group);
            if (mark.firstChild !== item.host) mark.replaceChildren(item.host);
        }
        for (const [key, items] of live) {
            for (let i = next.get(key)?.length ?? 0; i < items.length; i++) items[i]!.dispose();
        }
        live = next;
        keys = mounted;
    });
    listenForPreview(
        element,
        signal,
        ({ target }) =>
            target instanceof HTMLElement && target.classList.contains("st-value-mark") && owns(target) && current()
                ? target
                : undefined,
        (mark) => {
            const offset = position(mark);
            const key = keys.get(offset);
            if (key !== undefined) open(offset, key);
        }
    );
    function clear() {
        keys.clear();
        for (const group of live.values()) for (const item of group) item.dispose();
        live.clear();
    }
    return {
        refresh() {
            clear();
            layer.invalidate();
        },
        dispose() {
            stop();
            clear();
            layer.dispose();
        }
    };
}
