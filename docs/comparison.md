# Text comparison

The baseline is the version you compare your draft against. **Revert** copies a change from the
baseline into the draft. Your application decides when to accept or save a version.

## Mount a comparison

Load the [stylesheet](getting-started.md#open-the-first-editor) and give the container a height so
both panes can scroll. In an auto-height container the comparison starts at half the viewport height.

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

## Choose the baseline

| Pass as `baseline` | What appears on the left |
| --- | --- |
| `"saved"` | The last version the workspace loaded, saved or adopted. A conflict leaves this baseline intact. |
| `{ text, version }` | A private, read-only copy of a string or `TextBuffer`. |
| A `DocumentId` | A live workspace document. Its revision, written as a decimal string, identifies the version. |

To review a save conflict, call `comparison.controller.replaceBaseline(peerCopy)` after checking that
the reply belongs to this review. This preserves the draft and Undo history.
Call `comparison.controller.replaceBaseline("saved")` to follow saves again.

## How changes are identified

Each group of changed lines is a *hunk*. StTropez compares lines including their endings, then trims
matching UTF-16 units from each end. Text and line ranges exclude their end. Check `whitespaceOnly`
and `lineEndingOnly` to distinguish changes in spacing and line endings.

Only changed source rows get a tint. Paired rows up to 4,096 units also highlight the changed characters.
Insertions and deletions mark a point on the empty side. [Comparison palette](controls.md#theme)

Read `comparison.getSnapshot()` when `comparison.subscribe()` calls your listener.
When `snapshot.comparison.status` is `"ready"`, its hunks are exact for that generation.
While StTropez recalculates the diff, it can use edit history to place temporary markers.
Changing the baseline clears those markers.

## Revert a change

F7 and Shift+F7 move between changes, wrap at either end and reveal both sides.
The last focused caret determines `snapshot.selectedHunk`. It is `null` on an unchanged line or
while the diff is pending. Use `canNavigate` and `canRevert` to enable toolbar buttons.

For a Revert button, save the snapshot on press and pass it to `comparison.revertSelectedHunk(shown)`
on release. The command focuses the working pane and refuses to act if the selection or result changed.
Run commands after listeners finish.

For a list of changes, get each row’s hunk with `comparison.hunkAt(index)`. Invalid indices and pending
diffs give no handle. Call `hunk.revert()` to restore the whole change in one Undo step and move the
working caret to its start. Editing either side or closing the comparison invalidates the handle.
Revert requires write access and can’t run during composition.

## Restore a review after remounting

Pass language settings to the comparison for coloring and folding on both sides.
Call `find.attach(comparison)` to search either pane. Refreshing the baseline keeps its editor,
reruns Find and updates the positions of surviving folds.

Call `comparison.captureView()` before unmounting. After remounting, `comparison.restoreView(saved)` restores
the alignment, scroll linking and working view. It returns `stale` for a different working resource and
`refused` with reason `view-unavailable` when there is no state to restore. The baseline
selection, folds and scroll anchors apply only to the captured baseline identity, buffer and version.
A retained working view keeps its current scroll position, folds and selection.
A fresh working view uses the captured state. [Decorations](viewport.md#decoration-layers)

## Choose which pane receives a command

`comparison.activePane()` tracks focus and starts on the working pane. Each pane has a keymap.
Register a shared command once. A shortcut passes the editor where the user pressed it.
`comparison.commands.run` from a toolbar uses the active pane. Refresh cancels unfinished chords.

```ts
import type { TextComparison, TextEditor } from "sttropez/browser";

export function bindReviewNote(comparison: TextComparison, addNote: (pane: TextEditor) => void) {
    return comparison.commands.register({
        id: "review.note", label: "Add note", category: "Review", run: (_, pane) => addNote(pane)
    }, { keys: ["Mod+k Mod+j"] });
}
```

## Linked scrolling and aligned rows

Rows align and scroll together by default. Pass `rowsAligned: false` to start with independent rows and scrolling.
`scrollLinked: false` keeps alignment alone. `setRowsAligned(true)` enables linking again. Disable with
`setScrollLinked(false)`. Horizontal scroll and selections stay independent.

Alignment needs equal measured line heights. Padding fills insertions and one-sided folds. Rows folded on
both sides disappear. Navigating to a hidden change unfolds it. Padding contributes no copied text. Arrows
skip it, Page keys follow the grid and clicks select an adjacent source boundary. Each
[minimap](viewport.md#viewport-settings) follows its pane.

Linked scrolling accounts for folds and changed lines. If an edit preserves the visible rows, the panes
keep their alignment while StTropez updates the diff. A diff can be ready before scrolling and alignment
finish. Check `comparison.metrics()` for pending work.

## Save and close the review

Always send Save and Run to the working document, even when the baseline has focus.
Your app handles conflicts and three-way merges. [Review support](README.md#support-matrix)

Call `comparison.dispose()` before releasing views you retained. Disposing either editor also closes
the comparison. The final snapshot disables all actions.
