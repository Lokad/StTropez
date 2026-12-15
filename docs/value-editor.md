# Inline value editors

Use `attachValueEditor` to edit a piece of source with a host control. The editor anchors the
popup, guards the replacement and handles Undo. You supply the syntax, controls and styles.
You can attach several commands to one pane without a language server.

## Edit a date

This example handles one `due = "2026-12-15"` assignment per line. Put the caret anywhere
inside the quotes and press Alt+Shift+D. The [date field](../examples/date-field.ts) adds
validation and a retry message.

```ts
import { attachValueEditor, type TextEditor } from "sttropez/browser";

export function dates(editor: TextEditor) {
    return attachValueEditor(editor, {
        id: "due.edit",
        label: "Edit due date",
        keys: ["Alt+Shift+d"],
        targets({ buffer }, start) {
            const line = buffer.line(buffer.lineAt(start));
            const match = /^due = "([^"]*)"/.exec(line.text);
            if (!match) return [];
            const from = line.from + 'due = "'.length;
            const value = match[1]!;
            return [{ from, to: from + value.length, value }];
        },
        mount({ value }, { root, focus, readOnly, apply }) {
            const field = root.ownerDocument.createElement("input");
            field.type = "date";
            field.setAttribute("aria-label", "Due date");
            field.value = value;
            field.readOnly = readOnly;
            const save = root.ownerDocument.createElement("button");
            save.type = "button";
            save.textContent = "Apply";
            save.disabled = readOnly;
            save.onclick = () => {
                if (apply(field.value).status === "refused") save.textContent = "Retry";
            };
            root.append(field, save);
            focus(field);
        }
    });
}
```

Return absolute UTF-16 offsets and any extra fields your popup needs. The editor passes
the matching target to `mount`. Include both edges of a value in point queries, even
when the range is empty. The first matching target wins. Use `session.offset` to choose
which part to edit. A preview click supplies the start of the value.

## Popup lifetime

Mount inside `session.root`. Give the controls names, styles and keyboard behavior. Call
`session.focus(field)` after adding the field. Escape and `session.cancel()` dismiss the
popup. Confirmation and cancellation return focus to the issuing pane. Outside clicks
leave focus with the new destination.

`session.apply(text)` replaces the captured range once and returns the workspace edit result.

- `done` closes the popup. One Undo restores the previous text.
- `refused` with `input-pending` leaves the draft open. Tell the user to finish or cancel
  input in the other pane, then retry. A read-only pane allows inspection and refuses writes.
- `stale` means the session has ended. Discard the result.

A document edit, selection or fold change, another popup or disposal can end the session.
Call `refresh()` if external data changes the targets. Call `dispose()` to remove the
command and previews before the pane closes.

Register cleanup on `session.signal` before awaiting work. Check `signal.aborted` after
loading. A React caller can use this mount function with the same date targets.

```tsx
import { createRoot } from "react-dom/client";
import type { ValueEditorSession } from "sttropez/browser";

export function mount({ value }: { value: string }, session: ValueEditorSession) {
    const root = createRoot(session.root);
    session.signal.addEventListener("abort", () => root.unmount(), { once: true });
    root.render(
        <form onSubmit={event => {
            event.preventDefault();
            session.apply(String(new FormData(event.currentTarget).get("date")));
        }}>
            <input ref={field => { if (field) session.focus(field); }} type="date"
                name="date" aria-label="Due date" defaultValue={value} readOnly={session.readOnly} />
            <button disabled={session.readOnly}>Apply</button>
        </form>
    );
}
```

## Inline previews

Supply `preview(key, root, signal)` and return a `previewKey` on each target with artwork.
Give identical drawings the same key. Include every part that changes the picture.
The editor reserves a square, clips distant previews and reuses drawings as rows move.
The inert shadow root keeps preview text out of caret calculations. Style its contents
inside the root and release resources on abort.

## Migrating the icon picker

**Breaking change.** Remove imports of `attachIconPicker` and the icon catalog types from `sttropez/browser`.
Use the [standalone example](../examples/icon-picker/index.ts) with its grid and stylesheet,
or supply your own popup. The example registers `icons.pick` and Alt+I, accepts
`previewKey` in place of `current` and draws into a 64 × 64 canvas. The
[marker catalog](../examples/demo/markers.ts) builds valid pairs on demand.
The language-server color picker is unchanged.
