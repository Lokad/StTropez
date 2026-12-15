# Icon picker

Call `attachIconPicker` once per pane. The picker uses a local catalog and works without a
language server. Click an inline preview or press Alt+I (`icons.pick`) with the caret in a
value, even an empty one.

Type to filter by name. Click a tile or use the arrow keys to select it. A check mark identifies
the current value. **Apply** or Enter replaces just the value in one Undo step. Escape cancels.
Read-only panes allow browsing. If another pane has pending input, finish or cancel it
and apply the selection again. An edit to the document cancels the choice.

## Connect a catalog

This example recognizes one assignment per line, such as `icon = "sun"`. The replacement
range excludes the quotes.

```ts
import { attachIconPicker } from "sttropez/browser";
import type { TextEditor } from "sttropez/browser";

export function weatherIcons(editor: TextEditor) {
    const symbols = new Map([["sun", "☀"], ["cloud", "☁"], ["snow", "❄"]]);
    return attachIconPicker(editor, {
        targets({ buffer }, start) {
            const line = buffer.line(buffer.lineAt(start));
            const match = /^icon = "([^"]*)"/.exec(line.text);
            if (!match) return [];
            const name = match[1]!;
            const from = line.from + 'icon = "'.length;
            return [{
                from, to: from + name.length,
                current: symbols.has(name) ? name : undefined,
                choices: () => Array.from(symbols.keys(), key => ({ key, label: key, text: key }))
            }];
        },
        draw(key, canvas) {
            const context = canvas.getContext("2d")!;
            context.font = "48px sans-serif";
            context.fillStyle = "#398aca";
            context.textAlign = "center";
            context.fillText(symbols.get(key)!, 32, 49);
        }
    });
}
```

StTropez asks for targets in visible line fragments. When both query offsets are equal,
include a value touching the caret at either end. Return absolute UTF-16 offsets. Omit
`current` for an unknown value so the author can open the picker from the keyboard.

## Combine artwork

Give each choice a unique, stable key for the **whole preview**. For a bicycle on a circular
marker, the key can be `circle:bicycle` and the replacement text just `bicycle`. Compute
`choices()` from the captured companion value when the picker opens. Only list valid pairs.

If one value stores the whole marker, return `{ parts }` from `choices()`. Give each
`IconPart` a label and a `choices(selected)` function. The picker asks for the first part
when it opens, then for each part the author switches to. Tab to a part button and press
Space to switch from the keyboard.

`selected` is the complete preview key. When it’s undefined, supply a valid starting
combination. For example, the [map sample](../examples/demo/markers.ts) starts with stars
on several shapes. After the author picks a bicycle, the Shape button lists only shapes
that fit the bicycle. Each choice supplies the full replacement text, such as
`square/bicycle`. Only confirmation writes it.

Draw into the supplied 64 × 64 canvas. Share paths or a sprite across panes. For asynchronous
drawing, check the signal after loading and release per-preview resources on abort. The same
artwork may be in use elsewhere.

Call `refresh()` on each attachment if the catalog changes independently. Disposing the
editor removes its picker. To remove it earlier, call the attachment’s `dispose()`.
