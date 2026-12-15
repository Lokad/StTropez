# Folding

Folding hides a block’s body in one pane. Its text, offsets and Undo history stay available.

## Enable folding for a language

Set `settings.language.folds` to `true` for indentation folding. To recognize explicit markers too,
supply a configuration like the one below when mounting the editor or calling `editor.configure`.
Both methods of finding folds use the language’s tab size.

Pass `initiallyCollapseGroup: "regions"` to `mountTextEditor` to collapse the group the first time
the editor finds folds for this view. A fold containing the caret stays open. Remounting a retained
view preserves the user’s choices. New members of the group start expanded.

```ts
import type { LanguageConfiguration } from "sttropez/browser";

export const outline: LanguageConfiguration = {
    tabSize: 2,
    folds: { group: "blocks", markers: [{ start: "#region", end: "#endregion", group: "regions" }] },
};
```

`editor.folding?.collapse("regions")` collapses a group, preserving focus and selection.
Omit the group for all folds. Bind controls to the controller’s `getSnapshot()` and `subscribe()`.
Call `refresh()` when external discovery data changes.

## Supply your own outline

Line ranges start at zero and exclude the end. For example, `[lineFrom, lineTo) = [2, 5)` covers
lines 3 to 5 in the gutter. Collapsing it keeps line 3 visible and hides lines 4 and 5.

Capture document, view and fold version before asynchronous discovery. Publish a complete outline with
stable IDs. Omit `collapsed` to retain user choices.

```ts
import type { DocumentView, FoldVersion } from "sttropez";

export function publishSection(
    view: DocumentView, expected: FoldVersion, from: number, to: number
) {
    return view.folding.setRanges(expected, [
        { id: "section", from, to, group: "sections" }
    ]);
}
```

### How fold ranges map to visible rows

A `FoldRange` spans `[from, to)` UTF-16 units with a header and at least one body row. Ending at a line
start leaves that line visible. Folds must nest or stay disjoint, one per header. IDs are unique, nonempty
and at most 256 units. Optional groups must be nonempty. New folds start expanded.

If the revision or fold generation has changed, `view.folding.setRanges(expected, ranges)` returns
`false`. Invalid ranges throw before any change takes effect.

Use `view.folding.setCollapsed(expected, ids, collapsed)` with one ID or an array. An empty array
or an unknown ID cancels the entire request. Pass `{ moveHiddenCarets: true }` as a fourth argument
to move hidden carets to the ends of their headers and merge duplicates. Nonempty selections keep
both endpoints. Listeners see the updated folds and selections together.

`FoldIndex.rowAt` maps source to visible row, `lineAt` maps back, `headerAt` finds a header, and `hiddenBy`
identifies its containing fold. `sameProjection` compares hidden rows. `snapshot.regions` resolves all
ranges at that revision. Boundary edits may expand or remove folds. Folding preserves dirty state and
history.

## How the editor finds folds

An indented block includes blank lines inside it and excludes trailing blanks.
The default tab size is 4 (allowed range 1–256) and the default group is `"indentation"`.
Supply `group(headerLine, buffer)` to name groups by their zero-based header line.

Markers keep their declared group. Each prefix must fit on one line, follow indentation and end
at whitespace or the end of the line. Empty prefixes are invalid. An unclosed marker creates no fold.

### Use a custom outline

If `settings.language.folds` is a function, the editor waits 100 ms before calling it with the
document snapshot, abort signal and tab size. Return ranges, `{ ranges, isCurrent }`, a cursor or a
promise for any of these results.

When two folds share a header, the larger one wins. The controller discards crossing ranges.
`initiallyCollapsed` applies only to new folds. A block that grows over a visible selection endpoint
opens. The editor waits for pending input to finish before publishing the outline.
It ignores stale replies and keeps existing folds in place if discovery fails.

For work that spans several frames, return a cursor. The controller calls `next(budget)` and
`snapshot()` to obtain ranges at `ready`. Keep options stable. The controller disposes even a cursor
that arrives late. Indentation discovery counts visits, reads and output against a budget of 4,096
units by default. Choose a safe integer of at least 256. Whitespace scans, native calls and your
callbacks can take longer than one turn.

### Language-server discovery

`createLspFoldingClient(provider)` requests `textDocument/foldingRange` via `client.run({ document })`.
Cancel on abort, pass its `isCurrent` guard to the controller and dispose with the attachment.
[Language server](language-server.md)

```ts
import type { FoldDiscovery } from "sttropez/browser";
import type { LspFoldingClient } from "sttropez/protocol";

export function providerFolds(client: LspFoldingClient): FoldDiscovery {
    return async (document, signal) => {
        signal.throwIfAborted();
        const call = client.run({ document });
        const cancel = () => call.cancel();
        signal.addEventListener("abort", cancel, { once: true });
        try {
            return await call.result;
        } finally {
            signal.removeEventListener("abort", cancel);
        }
    };
}
```

Inclusive LSP end lines become exclusive offsets. Server kinds become groups. Character positions, collapsed
text, out-of-document ranges and ranges without body rows are ignored. Bare CR divides LSP lines, while the
editor needs LF for a second row. Malformed replies reject the batch. Expired captures reject with RPC code
`-32801`.

## Fold and unfold a block

Click the triangle beside the line number to fold or unfold a block. Focus returns to the editor.
When the triangle has focus, press Enter or Space to toggle it or Escape to return to the text.
Click the hidden-line count to expand the block without changing the selection. The count never
appears in copied text.

Ctrl/Cmd+Shift+[ and Ctrl/Cmd+Shift+] run `fold.collapse` and `fold.expand` at the caret.
`fold.collapse-all` and `fold.expand-all` take an optional group, e.g.
`editor.commands.run("fold.collapse-all", "imports")`.

If collapsing a block from the gutter or keyboard would hide the caret, it moves to the end of the
header. Typing there edits the header. Arrow and Page keys skip hidden rows. Find, comparison
navigation and explicit reveals open the target block. When setting folds through the API, you can
leave the caret inside a hidden row.

Gutter selection, triple-click and Ctrl/Cmd+L include the body and its line ending. A moved block stays
collapsed across discovery and Undo/Redo. Copies start expanded. Undoing Delete Lines restores each pane’s folds.

## Update or close an outline

Combine outline sources before calling `view.folding.setRanges`. Cancel outdated requests and publish
the new ranges after workspace listeners finish. Dispose subscriptions and controllers when the pane
closes. Keep the `DocumentView` to [restore its folds](viewport.md#scrolling-and-saved-views) on remount.
