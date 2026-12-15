# Text comparison

The baseline is the version you compare your draft against. **Revert** copies a change from the
baseline into the draft. Your application decides when to accept or save a version.

Give the host a definite height to constrain scrolling. In an auto-height host the panes share an initial height of half the viewport.

## Use

Size the container, load the [stylesheet](getting-started.md#open-the-first-editor) and supply a baseline.

```ts
import type { ComparisonBaseline, DocumentId, DocumentView, Workspace } from "sttropez";
import { mountTextComparison } from "sttropez/browser";

export function showChanges(
    host: HTMLElement, workspace: Workspace, working: DocumentId | DocumentView,
    baseline: ComparisonBaseline | DocumentId | "saved" = "saved"
) {
    return mountTextComparison(host, workspace, { working, baseline });
}
```

Pass a document ID as `working` to create a fresh view, or pass an existing `DocumentView` to keep its
selection and folds. The comparison disposes only the views it creates. Use `settings` for both panes,
or call `comparison.panes.working.configure(...)` to change just the working pane. Set `controls: false` for a
[custom toolbar](../tests/fixtures/comparison/controls.ts).

## Contract

### Identity and comparison state

Dispose the comparison when its host pane closes or switches documents. Pass `{ text, version }` with a string or a `TextBuffer` to create a private read-only document. A `DocumentId` baseline
follows that workspace document and uses its decimal revision as version. Use `baseline: "saved"` to follow
what the workspace last loaded, saved or adopted. A pending storage conflict keeps the last acknowledged baseline.
Call `comparison.controller.replaceBaseline(peerCopy)` to review a competing version.
Call `comparison.controller.replaceBaseline("saved")` to follow saves again.

Read `getSnapshot()` or `subscribe()`. A `ready` result has exact hunks for its `generation`. During a new
diff, both panes show mapped provisional markers when history permits. A new baseline clears them.

The mount reports `selectedHunk`, `canNavigate` and `canRevert`. The last focused caret selects a changed
line or exact point offset. An unchanged line or pending diff yields `null`. Run toolbar commands after
notification delivery. Disposal publishes a final snapshot with actions disabled.

### Exact text and scheduling

The comparison compares lines including endings, then trims equal UTF-16 edges. Hunk text and line bounds are
half-open. `whitespaceOnly` and `lineEndingOnly` classify changes. Paired rows up to 4,096 units highlight
changed characters. Uneven or longer rows use line tints. Revert restores whole hunks.

Mount the comparison in a container with a definite height so both panes have a scroll area.

### Revert a change

F7 and Shift+F7 wrap from the active caret and reveal both ranges.
Capture the snapshot on press. `revertSelectedHunk(shown)` on release focuses the working pane and refuses a
changed selection or result.

Bind a row to `hunkAt(index)`. `revert()` restores one hunk in one Undo and
places the working caret at its start. Invalid indices and pending diffs yield no handle. Editing either
side or closing expires it. Commands check composition, and revert requires write access.

When an asynchronous baseline arrives, check that it belongs to the intended review before calling `comparison.controller.replaceBaseline`. Replacing the baseline preserves working text and history.

### Baseline views and decoration

Pass language settings to the comparison for coloring and folds on both sides. Use `find.attach(comparison)` to search either pane. Disposing either pane closes the review. Refresh
preserves the baseline editor, reruns Find and maps surviving folds.

Call `comparison.captureView()` before unmounting. After remounting, `comparison.restoreView(saved)` restores
the alignment, scroll linking and working view. It returns `stale` for a different working resource and
`refused` with reason `view-unavailable` when there is no state to restore. The baseline
selection, folds and scroll anchors apply only to the captured baseline identity, buffer and version.
When the working pane uses the same retained view, its current scroll, folds and selection survive. A fresh working view uses the captured state. [Decorations](viewport.md#decoration-layers)

Only changed source rows get tinted. Insertions and deletions mark a point on the empty side. [Comparison palette](controls.md#theme)

`activePane()` tracks focus and starts on working. Register a shared command once. Shortcuts pass the
originating editor. Toolbar `commands.run` uses the active pane. Each pane has a keymap. Refresh expires
unfinished chords.

```ts
import type { TextComparison, TextEditor } from "sttropez/browser";

export function bindReviewNote(comparison: TextComparison, addNote: (pane: TextEditor) => void) {
    return comparison.commands.register({
        id: "review.note", label: "Add note", category: "Review", run: (_, pane) => addNote(pane)
    }, { keys: ["Mod+k Mod+j"] });
}
```

### Linked scrolling and aligned rows

Rows align and scroll together by default. Pass `rowsAligned: false` to start with independent rows and scrolling.
`scrollLinked: false` keeps alignment alone. `setRowsAligned(true)` enables linking again. Disable with
`setScrollLinked(false)`. Horizontal scroll and selections stay independent.

Alignment needs equal measured line heights. Padding fills insertions and one-sided folds. Rows folded on
both sides disappear. Navigating to a hidden change unfolds it. Padding contributes no copied text. Arrows
skip it, Page keys follow the grid and clicks select an adjacent source boundary. Each
[minimap](viewport.md#viewport-settings) follows its pane.

Linking maps through the diff and folds. Edits preserving visible line structure retain the grid during
recompute. Alignment waits for input and gestures to settle. A ready diff can precede settled panes.
`metrics()` reports pending scroll and alignment.

## Host responsibilities

Retain the baseline. Target Save and Run at the working resource regardless of focus. Dispose the comparison before releasing retained views.

The host supplies three-way merging and conflict resolution. [Review support](README.md#support-matrix)
