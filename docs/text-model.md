# Text model

`TextBuffer` holds immutable UTF-16 text. A position map follows offsets through an edit. The
[workspace](workspace.md) supplies document identity and revision.

## Follow a word through an edit

Capture the range and buffer together. Replacing `one` with `first` moves `two` two units right.

```ts
import { TextBuffer, anchoredRange } from "sttropez";

const original = TextBuffer.from("one\r\ntwo");
const secondWord = anchoredRange(original.length, 5, 8);
const change = original.apply([{ from: 0, to: 3, insert: "first" }]);
export const movedWord = change.mapping.mapRange(secondWord); // [7, 10)
export const secondLine = change.buffer.line(1).text;
// secondLine is "two"; original contains "one\r\ntwo".
```

## Buffers and coordinates

Lengths and offsets use UTF-16. `TextBuffer.from(text)` preserves every code unit, including a byte order
mark and unpaired surrogates. An offset may fall inside a [grapheme](unicode.md#graphemes-and-word-movement).

Line numbers start at zero. An empty buffer has one line. Every LF starts a new line, even at the
end of the file. A lone CR counts as content. In `"one\r\ntwo"`, both offset 3 and offset 4 map
to line 0, column 3. Converting that position back to an offset gives 3.

`length`, `lineCount` and `longestLineLength` are cached. Longest line includes CR and excludes LF.
`lineAt(offset)` counts preceding LFs. `positionAt(offset)` adds the UTF-16 column. `offsetAt(line)` returns
the start. `offsetAt({ line, column })` clamps long columns to content end.

`line(n)` gives `from` and `to` excluding LF or CRLF. Its `.text`, `slice(from, to)` and `text()` copy the
requested text. `chunks(from?, to?)` streams pieces that may split a line, code point or grapheme. Invalid
coordinates throw a `RangeError`. For example, an out-of-bounds slice carries the code
`invalid-utf-16-range`. Use safe integer offsets in `[0, length]`, ordered endpoints, existing lines and
nonnegative columns. Versions share unchanged storage. `equals` can scan all unshared text.

## Edits

For each edit, supply `{ from, to, insert }` with offsets in the original buffer and a string to insert.
Sort edits by position and keep ranges disjoint. Insertions at the same offset follow array order.

`apply(edits)` returns `{ buffer, mapping, changedUnits }`. Equal replacements drop out. A no-op returns the
original buffer, identity map and zero changed units. Otherwise it counts removed plus inserted units.
Invalid batches throw. `replace(from, to, insert)` returns just the buffer. Both are synchronous.

`textDifference(before, after)` accepts strings or buffers and returns the smallest single replacement, or `null` for equal text.
It skips shared buffer storage and compares other text in bounded slices. Use
[comparison](comparison.md) for review hunks.

## Position maps and anchors

Call `mapping.map(offset, affinity)` to get `{ offset, deleted }`. Affinity decides where an offset
lands when you type exactly there. If you insert `abc` at offset 5, `"before"` keeps it at 5 and
`"after"` (the default) moves it to 8. Inside a replacement, affinity chooses its start or end and
`deleted` is true. The old end maps past the replacement unless another edit starts there.

`anchoredRange(length, from, to)` excludes insertions at either edge. `mapRange` shrinks partly deleted
ranges and keeps endpoints ordered. `onDelete: "invalidate"` yields `undefined` when all original content
disappears or a point position is deleted.

The map from `buffer.apply` describes edits that changed text. Use `composePositionMaps(...maps)` to
follow a position through several revisions. The output length of each map must match the input length
of the next. `mapping.invert()` maps surviving positions back. For many ordered lookups,
`mapping.createMapper?.()` reuses its place until you ask for an earlier offset.

## Selection sets

Pass each selection as `{ anchor, head }`. The anchor is where the selection starts and the head is the
moving end. To select two words and make the second selection primary, pass its zero-based index.

```ts
import type { DocumentView } from "sttropez";

export function selectWords(view: DocumentView, revision: number) {
    // Offsets in "one two" at the supplied revision.
    return view.setSelections({
        expectedRevision: revision,
        ranges: [{ anchor: 0, head: 3 }, { anchor: 4, head: 7 }],
        primary: 1
    });
}
```

Read the sorted ranges and primary index from `view.getSnapshot().selectionSet`. Overlaps, duplicate carets and carets
touching a range merge. Adjacent nonempty ranges stay separate. Merging keeps the primary member’s direction
and affinities, otherwise the first supplied member’s.

Carets default to `"after"`. Nonempty ranges exclude edge insertions. The view maps its carets and selections
through every document edit. [Document views](workspace.md#document-views)

## Keep asynchronous edits on the right document

When you send text for analysis, keep its document ID and revision. Before using the result, check
both values and the edit permission. [Delayed replies](workspace.md#keep-a-delayed-reply-on-its-original-editor)

## Buffer diagnostics

Use `buffer.sharedEdge(other, "start", range)` to measure a common prefix or `"end"` for a suffix.
Each step reports the number of equal units confirmed so far. The count can stay the same while the
iterator examines another tree node. The range is optional. An empty range produces no steps.
Close the iterator if you stop early.

`buffer.metrics()` walks the buffer tree. `TextBuffer.retained(versions)` counts shared storage.
Run both outside input handlers. Limit edit batches and release unused versions.
