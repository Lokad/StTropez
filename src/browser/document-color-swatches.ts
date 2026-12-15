import { listenForPreview } from "./listen.ts";
import type { LspDocumentOwner } from "../protocol/lsp-client.ts";
import type { LspColor, LspDocumentColor } from "../protocol/lsp-features.ts";
import { colorClient } from "../protocol/lsp-language.ts";
import { documentColorMethod } from "../protocol/lsp-methods.ts";
import { documentRangeWatch } from "./document-range-watch.ts";
import type { TextEditor } from "./text-editor.ts";

const css = (c: LspColor) => `rgba(${c.red * 255}, ${c.green * 255}, ${c.blue * 255}, ${c.alpha})`;
const watch = documentRangeWatch<LspDocumentColor>(
    documentColorMethod,
    colorClient,
    ({ from, to, color }) => ({
        from,
        to,
        className: "st-document-color",
        before: "st-color-swatch",
        properties: { "--st-swatch-color": css(color) }
    }),
    { order: 35 }
);

export function mountSwatches(
    editor: TextEditor,
    owner: LspDocumentOwner,
    activate?: (item: LspDocumentColor) => void
) {
    const group = watch(editor, owner);
    const events = new AbortController();
    const { element } = editor;
    const interactive = "st-interactive-swatches";
    if (activate) {
        element.classList.add(interactive);
        const hit = (event: PointerEvent) => {
            const mark = event.target;
            if (!(mark instanceof HTMLElement) || !mark.classList.contains("st-color-swatch")) return;
            const point = editor.viewport.hitTest(event.clientX, event.clientY);
            if (point && point.revision === editor.view.getSnapshot().revision) {
                const swatch = mark.style.getPropertyValue("--st-swatch-color");
                return group.at(point.offset, (item) => css(item.color) === swatch);
            }
        };
        listenForPreview(element, events.signal, hit, activate);
    }
    return {
        ...group,
        dispose() {
            events.abort();
            if (activate) element.classList.remove(interactive);
            group.dispose();
        }
    };
}
