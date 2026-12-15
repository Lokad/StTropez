# Find and replace

Find searches one pane at a time. Replacements go into the document’s Undo history.
Literal search runs on the main thread. Regular expressions run in an optional worker.

## Attach a Find bar

Attach the bar to each editor you want to search. Focusing a pane makes it the search target.
To support regular expressions, pass the URL of the [packaged worker](packaging.md#package-contents-and-entry-points)
to the example below. For literal search alone, omit the `createWorker` option.

```ts
import { mountFindBar, type TextEditor } from "sttropez/browser";

export function mountSearch(toolbar: HTMLElement, pane: TextEditor, workerUrl: URL) {
    const bar = mountFindBar(toolbar, {
        createWorker: () => new Worker(workerUrl, { type: "module" }),
    });
    bar.attach(pane);
    return bar;
}
```

From a menu, call `bar.setTarget(editor)`, then `bar.open()` for Find or `bar.open({ replace: true })`
for Replace. `bar.close()` returns focus to the target. Set `targetLabel` to identify the file.

For a floating bar, use `placement: "overlay"` and set `position: relative` on a common ancestor of
`bar.element` and the panes. The bar reserves space above the text to keep the current match visible.

## Search from the keyboard

- **Ctrl/Cmd+F** opens Find with the selected text or the identifier at the caret, including a leading
  `$`. A multiline selection keeps the last query. Paste multiline text or press **Ctrl/Cmd+Enter**
  to add a line break.
- **F3** repeats the search. Next and Previous select a match and unfold it if necessary.
- **Ctrl/Cmd+H** opens Replace. Tab moves to the replacement field. Ctrl/Cmd+F returns to the query
  with both fields open. Ctrl+Alt+Enter replaces all matches and keeps Replace focused.

Search starts in case-insensitive literal mode. Typing previews the match without moving the selection.
If a regex search is pending, Find remembers the last direction you chose.

To search part of a file, select one or more ranges and turn on **In selection** (Alt+L in the bar).
Find shades those ranges and accepts only matches that fit entirely inside them. The ranges follow edits
until you turn the option off, close Find or switch panes. The option needs a nonempty selection.

## Display the search results

Call `bar.getSnapshot()` when `bar.subscribe()` notifies you. If no search is attached, the snapshot
is `null`. Otherwise it gives the number of matches, the zero-based index of the current match and
the wrap direction. Use `bar.metrics()` for [timings](testing.md#measuring-an-interaction).

Use `status` for progress, `reason` to decide what to do and `message` for display.
An earlier message can stay visible during a progress update. A refusal can indicate pending input,
missing permissions, an unavailable pane or worker, cancellation, invalid syntax or a failed operation.
If the workspace rejects an edit, Find passes on its reason. The `replacedCount` field includes
replacements that left the text unchanged.

### What counts as a literal match

Literal matches use nonoverlapping UTF-16 ranges. LF and CRLF match each other. A lone CR matches
only itself. Whole-word search checks the surrounding letters, numbers, connector punctuation,
combining marks and join controls.

## Replace one match or all matches

For a custom **Replace All** button, check that `editor.getSnapshot().readOnly` is false.
The Find snapshot must also have `status === "ready"` and `count > 0`.
Users can search the saved side of a comparison but can’t replace text there.

If a match is selected or previewed, **Replace** changes it. Otherwise it selects the next match.
After an edit you can replace a literal match as soon as Find has rechecked it. Find inserts the
replacement text verbatim and advances if the view, selection, focus and folds haven’t changed.

**Replace All** makes one Undo entry. Literal replacements finish before the call returns.
Regex replacements wait for the worker. Starting composition or changing the revision, selection,
permissions, query or target cancels a pending regex replacement.

## Regular expressions and worker limits

Enter a pattern without slashes. Matching is global, Unicode and multiline, with `i` when ignoring case. Row
anchors recognize LF and CRLF. Bare CR, U+2028 and U+2029 stay within rows. `(?:)` matches empty positions.
Replace Current skips the zero-width occurrence it just replaced.

Replacement supports `$$`, `$&`, numbered and named groups, and prefix/suffix substitutions. The bar also
decodes `\n` and `\\` in regex replacements.

| Worker limit | Value |
| --- | --- |
| Pattern / template | 4,096 / 32,768 UTF-16 units |
| Output | Total insertion is limited to the source length plus 512,000 UTF-16 units. Worker offsets and insertion lengths fit unsigned 32-bit integers. |
| Timing | The bar waits 80 ms after a query change. A worker request times out after 5 seconds. |

The worker caches results by document, revision and buffer. Cancelling a search during matching or
hitting the timeout terminates the worker. Find discards the replacement plan on failure, invalid ranges
or excess output. If you select overlapping text by hand, the whole selection must match the pattern
in context.

Call `bar.dispose()` and unsubscribe your listeners when the toolbar closes. For project-wide search,
your application collects results across files. [Support matrix](README.md#support-matrix)
