# Built-in controls

StTropez includes a Find bar, suggestions, hover cards, signature help, rename, quick fixes, a
location chooser, a color picker and a [local icon picker](icon-picker.md). You can [replace or disable individual language controls](language-features.md)
and [mount Find separately](search.md).

## Mount controls

Set the palette on a common ancestor of the editors, comparisons and Find bar. A Find bar outside the
editor needs the same colors as the editor.

```css
.workbench {
    --st-background: #f7f8fa;
    --st-foreground: #242831;
    --st-selection: #bdd9ff;
}
```

The toolbar hosts Find. The language controls belong to the editor. Call the returned function
when you remove the toolbar and language controls.

```ts
import { attachEditorLanguage, mountFindBar } from "sttropez/browser";
import type { TextEditor, LspWorkspace } from "sttropez/browser";

export function addControls(toolbar: HTMLElement, editor: TextEditor, provider: LspWorkspace) {
    const find = mountFindBar(toolbar);
    find.attach(editor);
    const language = attachEditorLanguage(editor, provider);
    return () => {
        language.dispose();
        find.dispose();
    };
}
```

## Popup behavior

Signature help can stay open while you choose a completion inside a function call.
Escape dismisses one popup at a time. Opening another language popup dismisses both.
Hover waits until the other popups close so it can’t cover a choice while you type.
The Find bar stays open independently.

The hover card offers **Code actions** for diagnostics and selections with known fixes,
**Edit color** for swatches and **Open link** for links your app allows.
Closing the card also disables its actions.

The location chooser shows a file, line and excerpt for each result. Arrow and Page keys move through the list.
Enter opens the destination and Escape dismisses it. [Opening another file](language-features.md#navigation-and-target-loading)

Return false from `beforeOpen()` to decline a quick fix, rename, hover or signature lookup. Set the hook
on `codeActions.control`, `rename.control`, `hover.control` or `signature`. Use `rename.control.onNotice(message)`
to display an empty rename result in a host status area.

## Theme

Use the selectors below for styling. Choose text colors that stay readable on selected text and on
the normal background. Set `color-scheme` on the container to match native controls such as select
menus. Use commands and observable state to control behavior. The viewport measures its own rows,
gutter and minimap.

Borders, secondary text, fields and hovered rows derive from the surface and text colors. The selected
row uses the selection color. In forced colors, the current completion, quick fix and pressed Find
toggle use the system highlight and an outline.

| Control | Root and state selectors | Optional overrides |
| --- | --- | --- |
| All | Set on the surrounding host | `--st-background`, `--st-foreground`, `--st-selection`, `--st-font`, `--st-focus-ring` |
| Find | `.st-find-bar`, `.st-find-options [aria-pressed="true"]`, `.st-find-status` | `--st-find-background`, `--st-find-border` |
| Completion | `.st-completion`, `[role="option"][aria-selected="true"]` | `--st-completion-background`, `--st-completion-selected` |
| Locations | `.st-navigation`, `[role="option"][aria-selected="true"]` | Completion colors |
| Hover | `.st-hover`, `.st-documentation` | `--st-hover-background` |
| Signature help | `.st-signature`, `mark` | `--st-signature-background`, `--st-signature-parameter-background`, `--st-signature-parameter-text` |
| Rename | `.st-rename`, `del`, `ins` | `--st-rename-removed`, `--st-rename-added` |
| Quick fixes | `.st-code-actions`, `[data-chosen="true"]` | `--st-code-actions-background`, `--st-code-actions-selected`, rename excerpt colors |
| Icon picker | `.st-icon-picker`, `.st-icon-grid [aria-pressed="true"]`, `.st-icon-mark` | Selection color and focus ring |
| Color picker | `.st-color-picker`, `del`, `ins` | `--st-code-actions-background`, rename excerpt colors |
| Find matches | `.st-search-match`, `.st-search-current` | `--st-search-match`, `--st-search-border`, `--st-search-current`, `--st-search-current-border` |
| Comparison | `.st-comparison`, `.st-comparison-removed`, `.st-comparison-added` | `--st-comparison-baseline-line`, `--st-comparison-working-line`, `--st-comparison-baseline-bar`, `--st-comparison-working-bar`, `--st-comparison-removed`, `--st-comparison-added`, `--st-padding-mark` |
| Gutter, folds and active line | `.st-viewport-gutter`, `.st-fold-summary` | `--st-gutter-foreground`, `--st-fold-summary`, `--st-fold-summary-background`, `--st-current-line`, `--st-current-line-border` |
| Viewport | Set on the surrounding host | `--st-font-size`, `--st-line-height`, `--st-column-ruler`, `--st-minimap-border`, `--st-minimap-marker` |
| Source annotations | Set on the surrounding host | `--st-bracket-background`, `--st-bracket-border`, `--st-snippet-field-border`, `--st-character-warning-background`, `--st-character-warning-border` |
| Language annotations | Set on the surrounding host | `--st-definition-link-color`, `--st-diagnostic-color`, `--st-diagnostic-warning-color`, `--st-diagnostic-information-color`, `--st-diagnostic-hint-color`, `--st-occurrence-text`, `--st-occurrence-read`, `--st-occurrence-border` |
