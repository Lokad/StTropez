# Built-in controls

Find, completion, hover, signature help, rename, quick fixes, locations and the color picker share the editor palette.

Pass `linkPolicy: { canOpenLink, openLink }` to `attachEditorLanguage`. Both callbacks receive the URI string. The first authorizes the destination and the second opens it. The policy handles links in hover, signature help and document navigation.
The `link.open` and `color.edit` commands act on the item under the caret when its control is available.
Each control is optional. Set the palette on a common ancestor of the editor, comparison and Find bar.
The comparison fills a container with a definite height. For a floating Find bar, pass
`placement: "overlay"` to `mountFindBar` and position a common ancestor of its host and the editor
with `position: relative`. Opening Find then keeps the editor's height and scroll position.

## Mount controls

```css
.workbench {
    --st-background: #f7f8fa;
    --st-foreground: #242831;
    --st-selection: #bdd9ff;
}
```

```ts
import { attachEditorLanguage, mountFindBar } from "sttropez/browser";
import type { TextEditor } from "sttropez/browser";
import type { LspWorkspace } from "sttropez/protocol";

export function addControls(toolbar: HTMLElement, editor: TextEditor, provider: LspWorkspace) {
    const find = mountFindBar(toolbar);
    find.attach(editor);
    const language = attachEditorLanguage(editor, provider, {
        completion: { list: true },
        hover: { popup: true },
        codeActions: { popup: true }
    });
    return () => {
        language.dispose();
        find.dispose();
    };
}
```

## Popup behavior

Inside a call, signature help can stay open while you choose a completion. Opening another language
popup dismisses both. Pointer hover waits until the editor has no active popup so it cannot cover a choice while the user types. Escape dismisses
one popup at a time. The Find bar has its own lifetime.

A hover card offers Code actions on a diagnostic or a selection with known fixes. Edit color appears
on swatches and Open link on links accepted by the attachment. `hover.popup.actions(point, state)` can
return host buttons with a `label` and a `run` callback. Stale buttons expire with the card.

`navigation.chooser.capture(kind, offset)` captures a destination callback or returns `undefined` to decline.
One result opens directly. For several, the chooser shows file, line and excerpt. Use arrows or Page Up/Down,
Enter to open and Escape to dismiss. `fileLabel(destination)` supplies the display name for a result, using its document ID or URI. Results expire on focus or selection changes.

Use `codeActions.popup.beforeOpen` to decline a request by returning false. Rename calls
`rename.popup.beforeOpen` before capturing the source. To display an empty rename result in your own status
area, supply `rename.popup.onNotice(message)`. The hover popup calls `beforeInspect("pointer" | "keyboard")`
before starting a lookup. Return false to suppress it.

## Labels and messages

Pass the same `strings` object to `mountTextEditor`, `mountTextComparison` and an external `mountFindBar`.
Both review panes inherit it. Each entry is optional and defaults to English.

| Formatter | What the host supplies |
| --- | --- |
| `text(label)` | A translation of the fixed English caption, including button titles and field labels such as Find, Replace and Close. Return the supplied caption for an unknown label. |
| `commandLabel(id, fallback)` | A command-menu label, read when the menu asks for it. |
| `findStatus`, `resultPosition`, `resultPage` | Search progress, the selected result, and the visible page range. |
| `completionStatus`, `omittedCompletions` | Completion counts and filtering hints, and a description of omitted choices. |
| `reviewChanges`, `readOnlyFile`, `location`, `truncated` | Pluralized change counts, file notices, one-based positions and truncated excerpts. |
| `heading`, `excerpt`, `statusText`, `restoreHint` | Review pane headings, hunk excerpts, status and the restore tooltip. |

## Theme

The root and state selectors in the table are styling hooks for hosts. Use commands or observable state to
control behavior. The viewport measures its own row, gutter and minimap dimensions.

Borders, secondary text, fields and hovered rows derive from the surface and text colors. The selected
row uses the selection color. In forced colors, the current completion, quick fix and pressed Find
toggle use the system highlight and an outline.

| Control | Root and state selectors | Optional overrides |
| --- | --- | --- |
| All | Set on the surrounding host | `--st-background`, `--st-foreground`, `--st-selection`, `--st-font`, `--st-focus-ring` |
| Find | `.st-find-bar`, `.st-find-options [aria-pressed="true"]`, `.st-find-status` | `--st-find-background`, `--st-find-border` |
| Completion | `.st-completion`, `[role="option"][aria-selected="true"]` | `--st-completion-background`, `--st-completion-selected` |
| Locations | `.st-locations`, `[role="option"][aria-selected="true"]` | Completion colors |
| Hover | `.st-hover`, `.st-documentation` | `--st-hover-background` |
| Signature help | `.st-signature`, `mark` | `--st-signature-background`, `--st-signature-parameter-background`, `--st-signature-parameter-text` |
| Rename | `.st-rename`, `del`, `ins` | `--st-rename-removed`, `--st-rename-added` |
| Quick fixes | `.st-code-actions`, `[data-chosen="true"]` | `--st-actions-background`, `--st-actions-selected`, rename excerpt colors |
| Color picker | `.st-color-picker`, `del`, `ins` | `--st-actions-background`, rename excerpt colors |
| Find matches | `.st-search-match`, `.st-search-current` | `--st-search-match`, `--st-search-border`, `--st-search-current`, `--st-search-current-border` |
| Comparison | `.st-comparison`, `.st-comparison-removed`, `.st-comparison-added` | `--st-comparison-baseline-line`, `--st-comparison-working-line`, `--st-comparison-baseline-bar`, `--st-comparison-working-bar`, `--st-comparison-removed`, `--st-comparison-added`, `--st-padding-mark` |
| Gutter, folds and active line | `.st-viewport-gutter`, `.st-fold-summary` | `--st-gutter-foreground`, `--st-fold-summary`, `--st-fold-summary-background`, `--st-current-line`, `--st-current-line-border` |
| Viewport | Set on the surrounding host | `--st-font-size`, `--st-line-height`, `--st-column-ruler`, `--st-minimap-border`, `--st-minimap-marker` |
| Source annotations | Set on the surrounding host | `--st-bracket-background`, `--st-bracket-border`, `--st-snippet-field-border`, `--st-character-warning-background`, `--st-character-warning-border` |
| Language annotations | Set on the surrounding host | `--st-definition-link-color`, `--st-diagnostic-color`, `--st-diagnostic-warning-color`, `--st-diagnostic-information-color`, `--st-diagnostic-hint-color`, `--st-occurrence-text`, `--st-occurrence-read`, `--st-occurrence-border` |

## Host responsibilities

Choose a foreground that is legible on both the background and selection. Give a Find bar mounted
outside the editor the same theme. Set native `color-scheme` on the host for browser-owned UI such as
the select menu. Dispose controls when their host goes away. See [Find](search.md) and
[language features](language-features.md) for command and provider behavior.
