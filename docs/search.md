# Find and replace

Find searches one pane. Replacements share its Undo history. Literal search runs on the main thread, regex
in an optional worker.

## Use

Attach searchable panes to the bar. Ctrl/Cmd+F opens Find, Ctrl/Cmd+H opens Replace and F3 repeats.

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

Use `bar.setTarget(editor)` when opening Find from a menu. `bar.open()` focuses Find and `bar.open({ replace: true })` opens Replace.
`bar.close()` returns focus to the target. `bar.element` is the toolbar root. Focusing an attached editor also selects it. Ctrl+Alt+Enter replaces all and keeps Replace focused.
Find starts with a single-line selection or the identifier at the caret, including a leading `$`. A multiline selection keeps the last query.
Paste multiline text or use Ctrl/Cmd+Enter to insert a line break. In Replace, Tab moves from the query to
the replacement. Ctrl/Cmd+F returns to the query and keeps both fields open.

Use `targetLabel` to name the document being searched. For a floating bar, use `placement: "overlay"` and set `position: relative` on a common ancestor of the bar and panes. The bar reserves room above the text so the current match stays visible. Supply the compiled `entries.regexWorker` from the matching package to enable regex.

## Contract

### Options, matches and commands

The bar starts in case-insensitive literal mode. Typing previews a match while preserving the selection. Next and Previous select the match and reveal any folded text. A pending regex search remembers the latest direction.

Select one or more ranges, then turn on **In selection** (Alt+L in the bar). Find shades the captured ranges and searches and replaces only complete matches inside them. The ranges follow edits until you turn the toggle off, close Find or switch panes. An empty selection leaves the toggle off.

Read `bar.getSnapshot()` or subscribe for the count, zero-based `current` match and wrap direction. While a search is attached, `bar.metrics()` reports its scan and replacement timings.

Use `reason` for decisions, `message` for display and `status` for progress.
`replacedCount` includes accepted no-ops. `count` counts current matches. Refusals distinguish permissions,
composition, unavailable pane or backend, cancellation, invalid regex syntax and other search or replacement failures. Rejected
transactions forward the workspace reason. Progress can retain an earlier notice.

### Literal matching and scheduling

Literal matches occupy nonoverlapping UTF-16 ranges. LF and CRLF match across line endings. Bare CR stays literal. Whole-word search considers adjacent letters, numbers, connectors, combining marks and join controls.

### When a match can be replaced

Enable Replace All when editable, `status === "ready"` and `count > 0`. Observe `readOnly`. The saved
comparison pane allows navigation only.

Replace replaces a selected or previewed match, otherwise it navigates. Confirmed literal
matches remain replaceable during repair. Literal replacement inserts verbatim. Find advances while view,
selection, focus and folds remain current.

Replace All commits indexed literal matches before returning. Regex waits for the worker and cancels
on composition or a change of revision, selection, permissions, query or target. Both use one Undo entry.


### Regular expressions and worker limits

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

The worker caches by document, revision and buffer. Timeout or cancellation during matching terminates it.
Invalid ranges, excess output or failure discard the plan. For a manually selected overlap, replace only an entire selection matching
in context.

## Host responsibilities

Supply a worker factory for regex. Dispose the bar and its subscriptions when its host closes.

The host collects project-wide results. [Support matrix](README.md#support-matrix)
