# Unicode

Text offsets count UTF-16 code units. The caret moves by grapheme, which is what you usually see
as one character. For example, an `e` followed by a combining accent takes two units but only one
caret step. Browsers can disagree on rare sequences because each uses its own `Intl.Segmenter`.

## Show warnings for unusual characters

Enable `characterWarnings` in the editor settings. To build a tooltip for a short range, read the
first batch of warnings. For larger ranges, use [the continuation offset](#character-warnings).

```ts
import { characterWarningLabel } from "sttropez";
import type { TextEditor } from "sttropez/browser";

export function firstWarningLabels(editor: TextEditor, from: number, to: number) {
    const batch = editor.characterWarnings.query(from, to);
    return batch?.warnings.map(characterWarningLabel) ?? [];
}
```

## Graphemes and word movement

Deleting a character removes one grapheme, including both halves of a CRLF line ending.
Deleting a selection uses its exact bounds. For [paired delimiters](editor.md#language-configuration),
Backspace between the two characters can remove both.

When a character’s boundaries depend on its neighbors, the editor indexes the entire line and its
ending. It reuses that index until the buffer or line changes.

Word movement groups letters, numbers and connector punctuation. Marks and join controls attach to their
base. Other symbols form runs. Word commands scan within a logical line, stop at its boundaries and snap
the result to a grapheme before moving or deleting.

### Browser caret geometry

Hit tests and selections use browser glyph rectangles on left-to-right rows. Left/Right follow logical stops
across newlines and skip hidden rows.

## Character warnings

`editor.configure({ characterWarnings: true })` enables all categories. Disable individual `categories` or
`allow` one code point per entry.

| Category | Flags |
| --- | --- |
| `bidi-control` | Directional marks, embeddings, overrides and isolates |
| `bom` | U+FEFF after offset zero |
| `non-breaking-space` | U+00A0, U+2007, U+202F |
| `invisible` | Other default ignorables, including joiners and variation selectors |
| `unusual-space` | Other whitespace beyond space, tab, CR and LF |

A marker covers the visible grapheme. `editor.characterWarnings.query(from, to, limits)` identifies
the individual code point and returns `null` if warnings are unavailable.

If `batch.complete` is false, continue with `editor.characterWarnings.query(batch.nextFrom, to)`.
Keep the original end offset. Check `batch.isCurrent()` before continuing or displaying delayed
results. Edits, changes to the warning settings or closing the pane invalidate the batch.

Set `--st-character-warning-background` and `--st-character-warning-border` to style markers.
Change settings after listeners finish. Read the active policy or `false` from
`editor.settings().characterWarnings`. Invalid settings leave the policy unchanged.

### Limits

| Operation | Limit |
| --- | --- |
| Word scan | 256 units plus one for a surrogate pair. Work counts scanned units. |
| Warning query | Defaults to 4,096 units, 256 warnings. Integer limits require `maxUnits >= 2`, `maxWarnings >= 1`. Reads at most `maxUnits + 5` units. |

## Choose the editor font

Set `--st-font` on the host. Use `@font-face` or load a `FontFace` into the editor document’s `fonts` set
and remove it after use. [Unicode license](../licenses/Unicode-3.0.txt) ·
[Regeneration](testing.md#unicode-regeneration)

[Physical keyboard and font checks](README.md#support-matrix)
