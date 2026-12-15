import { attachValueEditor, type TextEditor } from "sttropez/browser";

/** Edit a quoted due date without a language provider or inline artwork. */
export function mountDateField(editor: TextEditor) {
    return attachValueEditor(editor, {
        id: "due.edit",
        label: "Edit due date",
        keys: ["Alt+Shift+d"],
        targets({ buffer }, start) {
            const line = buffer.line(buffer.lineAt(start));
            const match = /\bdue\s*=\s*"([^"]*)"/.exec(line.text);
            if (!match) return [];
            const value = match[1]!;
            const to = line.from + match.index + match[0].length - 1;
            return [{ from: to - value.length, to, value }];
        },
        mount({ value }, { root, focus, readOnly, apply, cancel }) {
            const owner = root.ownerDocument;
            const date = owner.createElement("input");
            date.type = "date";
            date.setAttribute("aria-label", "Due date");
            date.value = value;
            date.required = true;
            date.readOnly = readOnly;
            const save = owner.createElement("button");
            save.textContent = "Apply date";
            save.disabled = readOnly;
            const close = owner.createElement("button");
            close.textContent = "Close";
            close.onclick = cancel;
            const status = owner.createElement("div");
            status.setAttribute("role", "status");
            save.onclick = () => {
                if (!date.reportValidity()) return;
                const result = apply(date.value);
                if (result.status === "refused" && result.reason === "input-pending")
                    status.textContent = "Finish input in the other pane and try again.";
            };
            root.style.cssText = "background:Canvas;color:CanvasText;border:1px solid;padding:8px";
            root.append(date, save, close, status);
            focus(date);
        }
    });
}
