import { Workspace } from "sttropez";
import { mountTextEditor } from "sttropez/browser";
import { mountIconPicker } from "../../../examples/icon-picker/index.ts";
import type { IconCatalog, IconTarget } from "../../../examples/icon-picker/index.ts";

/** A shared catalog with ten possible backgrounds per symbol. */
export function mountCatalog(text: string, count: number, readOnly = false) {
    const workspace = new Workspace();
    const file = workspace.createTextResource({
        title: "markers",
        key: { scope: "test", resource: "markers", variant: "working" },
        text
    });
    const stats = { draws: 0, live: 0, lists: 0 };
    const shapes = ["circle", "square", "pin", "star", "flag", "heart", "shield", "hex", "triangle", "ring"];
    const provider: IconCatalog = {
        targets({ buffer }, start) {
            const line = buffer.line(buffer.lineAt(start));
            const targets: IconTarget[] = [];
            for (const match of line.text.matchAll(/(\w+):(\w*)/g)) {
                const from = line.from + match.index;
                const shape = match[1]!,
                    symbol = match[2]!;
                function target(from: number, value: string, shapeField: boolean): IconTarget {
                    const key = (name: string) => (shapeField ? name + ":" + symbol : shape + ":" + name);
                    return {
                        from,
                        to: from + value.length,
                        previewKey: /^i\d+$/.test(symbol) ? key(value) : undefined,
                        choices() {
                            stats.lists++;
                            const names = shapeField ? shapes : Array.from({ length: count }, (_, i) => "i" + i);
                            return names.map((text) => ({ text, label: text, key: key(text) }));
                        }
                    };
                }
                targets.push(target(from, shape, true), target(from + shape.length + 1, symbol, false));
            }
            return targets;
        },
        async draw(key, canvas, signal) {
            stats.draws++;
            stats.live++;
            signal.addEventListener("abort", () => stats.live--, { once: true });
            // Intentionally finish after cancellation to catch stale paints on recycled canvases.
            await new Promise((resolve) => setTimeout(resolve, 10));
            canvas.dataset.key = key;
            canvas.textContent = key; // Fallback text must stay out of the editor’s source offsets.
            const context = canvas.getContext("2d")!;
            context.fillRect(4, 4, 56, 56);
        }
    };
    function pane(name: string, locked: boolean) {
        const host = document.createElement("section");
        host.id = name;
        host.style.cssText = "width:48vw;height:420px;display:inline-block";
        document.body.append(host);
        const editor = mountTextEditor(host, workspace, file.documentId, { readOnly: locked, ariaLabel: name });
        return { editor, picker: mountIconPicker(editor, provider) };
    }
    const first = pane("first", readOnly),
        second = pane("second", false);
    return { first, second, stats, text: () => second.editor.document().buffer.line(0).text };
}
