import { attachValueEditor } from "sttropez/browser";
import type { TextEditor, ValueEditorOptions, ValueTarget } from "sttropez/browser";
import { iconGrid } from "./grid.js";
import "./style.css";

export interface IconChoice {
    /** Unique within the list. Include everything that changes the picture. */
    readonly key: string;
    readonly label: string;
    /** Exact source text to insert in the target range. */
    readonly text: string;
}

export interface IconPart {
    readonly label: string;
    readonly choices: (selected: string | undefined) => readonly IconChoice[];
}

export interface IconTarget extends ValueTarget {
    /** Resolve valid alternatives for this snapshot only when the picker opens. */
    readonly choices: () => readonly IconChoice[] | { readonly parts: readonly IconPart[] };
}

export interface IconCatalog {
    readonly targets: ValueEditorOptions<IconTarget>["targets"];
    readonly draw: (key: string, canvas: HTMLCanvasElement, signal: AbortSignal) => void | Promise<void>;
}

/** A local picker shared by the demo and its test host. */
export function mountIconPicker(editor: TextEditor, catalog: IconCatalog) {
    const owner = editor.element.ownerDocument;
    function draw(key: string, signal: AbortSignal) {
        const canvas = owner.createElement("canvas");
        canvas.width = canvas.height = 64;
        const fail = (error: unknown) => {
            if (signal.aborted) return;
            canvas.style.background = "linear-gradient(45deg, transparent 47%, currentColor 48% 52%, transparent 53%)";
            reportError(error);
        };
        try {
            catalog.draw(key, canvas, signal)?.catch(fail);
        } catch (error) {
            fail(error);
        }
        return canvas;
    }
    return attachValueEditor<IconTarget>(editor, {
        id: "icons.pick",
        label: "Pick icon",
        keys: ["Alt+i"],
        targets: catalog.targets,
        preview(key, root, signal) {
            const canvas = draw(key, signal);
            Object.assign(canvas.style, { display: "block", width: "100%", height: "100%" });
            root.append(canvas);
        },
        mount(target, session) {
            const { root, signal, readOnly } = session;
            const current = target.previewKey;
            const list = target.choices();
            const parts = "parts" in list ? list.parts : [];
            const choices = "parts" in list ? (parts[0]?.choices(current) ?? []) : list;
            root.className = "icon-picker";
            root.setAttribute("role", "dialog");
            root.setAttribute("aria-label", "Pick icon");
            const notice = owner.createElement("div");
            notice.setAttribute("role", "status");
            notice.textContent = "Finish input in another pane before applying this icon.";
            notice.hidden = true;
            root.append(notice);
            const { metadata } = editor.workspace.resource(editor.view.documentId);
            signal.addEventListener(
                "abort",
                metadata.subscribe(() => {
                    if (!metadata.getSnapshot().inputPending) notice.hidden = true;
                }),
                { once: true }
            );
            const grid = iconGrid(root, {
                choices,
                parts,
                current,
                readOnly,
                preview(key) {
                    const lifetime = new AbortController();
                    const canvas = draw(key, lifetime.signal);
                    return { canvas, dispose: () => lifetime.abort() };
                },
                finish(choice) {
                    if (!choice) return session.cancel();
                    const result = session.apply(choice.text);
                    if (result.status === "refused" && result.reason === "input-pending") {
                        notice.hidden = false;
                        session.focus(grid.input);
                    }
                }
            });
            signal.addEventListener("abort", grid.dispose, { once: true });
            session.focus(grid.input);
        }
    });
}
