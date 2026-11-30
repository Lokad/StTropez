# Find and replace

Find searches one pane. Replacements share its Undo history. Literal search runs on the main thread, regex
in an optional worker.

## Use

For an overlay, position the common editor and bar container with `position: relative`. The bar reserves room above the text so the current match stays visible. Attach searchable panes to the bar. Ctrl/Cmd+F opens Find, Ctrl/Cmd+H opens Replace and F3 repeats.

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

Use `bar.setTarget(editor)` when opening Find from a menu. `bar.open()` focuses Find and `bar.open(true)` opens Replace.
`bar.close()` returns focus to the target. `bar.element` is the toolbar root. Focusing an attached editor also selects it. Ctrl+Alt+Enter replaces all and keeps Replace focused.
Find starts with a single-line selection or the word at the caret. A multiline selection keeps the last query.
Paste multiline text or use Ctrl/Cmd+Enter to insert a line break. In Replace, Tab moves from the query to
the replacement. Ctrl/Cmd+F returns to the query and keeps both fields open.

Customize `strings.findStatus`, `strings.text` and `targetLabel`. For a floating bar, use `placement: "overlay"` and position a common ancestor of the bar and panes. The bar reserves room above the text. Supply the compiled `entries.regexWorker` from the matching package to enable regex.

## Contract

### Options, matches and commands

The bar starts in case-insensitive literal mode. Typing previews a match while preserving the selection. Next and Previous select the match and reveal any folded text. A pending regex search remembers the latest direction.

Read `bar.getSnapshot()` or subscribe for the count, zero-based `current` match and wrap direction. While a search is attached, `bar.getDiagnostics()` reports its scan and replacement timings.

Use `reason` for decisions, `message` for display and `status` for progress.
`replacedCount` includes accepted no-ops. `count` counts current matches. Refusals distinguish permissions,
composition, unavailable pane or backend, cancellation, invalid regex syntax and other search or replacement failures. Rejected
transactions forward the workspace reason. Progress can retain an earlier notice.

### Literal matching and scheduling

Literal matches occupy nonoverlapping UTF-16 ranges. LF and CRLF match across line endings. Bare CR stays literal. Whole-word search considers adjacent letters, numbers, connectors, combining marks and join controls.

<a id="replacement-and-authority"></a>

### When a match can be replaced

Enable Replace All when editable, `status === "ready"` and `count > 0`. Observe `readOnlyReason`. The saved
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
| Output | `maxOutputUnits` limits total insertion, by default the source length plus 512,000 units. Worker offsets and insertion lengths fit unsigned 32-bit integers. |
| Timing | `regularExpressionDelayMs` defaults to 80 ms (0–1,000). Positive finite `timeoutMs` defaults to 5,000 ms. |

The worker caches by document, revision and buffer. Timeout or cancellation during matching terminates it.
Invalid ranges, excess output or failure discard the plan. For a manually selected overlap, replace only an entire selection matching
in context.

## Host responsibilities

Supply the worker, label partial counts and bind controls to the pane and its edit permissions. Dispose
controllers and subscriptions on detach. A disposed controller exposes its last snapshot and rejects new subscriptions.

The host collects project-wide results. [Support matrix](README.md#support-matrix)
