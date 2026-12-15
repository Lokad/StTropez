# Editor

Editors on the same document share text and Undo. Each view has its own carets, folds and scroll.

## Mount an editor

Load the stylesheet and give the container a height. Pass a document ID to start with a fresh view.
To reopen a pane with its selection, folds and scroll position, pass the same `DocumentView` again.
[First editor](getting-started.md#open-the-first-editor)

```ts
import type { DocumentView, Workspace } from "sttropez";
import { mountTextEditor } from "sttropez/browser";
import type { ViewState } from "sttropez/browser";

export function attachSource(
    host: HTMLElement, workspace: Workspace,
    view: DocumentView, saved?: ViewState
) {
    const editor = mountTextEditor(host, workspace, view, {
        ariaLabel: "Source",
        settings: {
            language: { tabSize: 4, insertSpaces: true, lineComment: "//",
                blockComment: { open: "/*", close: "*/" }, enter: "keep" },
            bracketMatching: true, columnRulers: [80], highlightCurrentLine: true
        }
    });
    try {
        if (saved) editor.restoreView(saved);
        return editor;
    } catch (error) {
        editor.dispose();
        throw error;
    }
}
```

When the pane closes or switches files, call `editor.dispose()`. This cancels pending input and removes
the editor’s attachments. If you passed a document ID, the editor also disposes the view it created.
If you passed your own view, dispose it when you finish using it. See [Mount an editor in React](getting-started.md#mount-an-editor-in-react).

To restore a pane with a fresh view, save `editor.captureView()` before disposal. Keep the saved state
with the document and pane it came from.

### Mounting and presentation

`ariaLabel` defaults to the document title. Set `readOnly: true` when mounting a preview. Users can
navigate, copy and search it. Other panes can edit the same document. To prevent all edits, revoke the
[resource’s edit permissions](workspace.md#transactions-and-history).

Remount the pane to change `readOnly`. For display and editing options, call `editor.configure()`
and read `editor.settings()`.
[Viewport settings](viewport.md#viewport-settings) · [Character warnings](unicode.md#character-warnings)

`editor.getSnapshot()` and `editor.subscribe()` report focus, composition, disabled state and `readOnly`.
`editor.focus()` resumes typing without scrolling. Disabled input cannot take focus.

## Reveal a destination

`editor.reveal()` takes zero-based `{ line, column }`, directed `{ start, end }` or ordered `{ revision, from, to }`
UTF-16 coordinates. Omit `to` to reveal a single offset. It clamps integers, opens folds and scrolls.

```ts
import type { TextEditor } from "sttropez/browser";

export function openProblem(editor: TextEditor, revision: number, from: number, to: number) {
    return editor.reveal({ revision, from, to }, { select: true, focus: true });
}
```

By default, revealing a range leaves focus and selection alone. The example changes both, even in a
read-only pane. Use `align` to choose `"nearest"`, `"center-if-outside"`, `"start"` or `"center"`.

On success, `value` contains the range after clamping. A changed revision or closed view returns
`stale`. Composition or another active input operation returns `refused` with reason `view-unavailable`.

## Input and host commands

Keyboard navigation and column selection finish before the next input. A following paste gets its
own Undo step.

While a pane is composing a character, handling a captured insertion or running Replace All, only that
pane’s own input can edit the document. Typing there can interrupt its replacement. Forward user edits
and Undo to the workspace and handle `input-pending` if it refuses them. The same restriction applies to
Save. Use `isEditorIdle(editor)` to check a single pane.

Listen for [input conflicts](#edit-intent-and-input-recovery) to recover text rejected by an edit or
transform. See the [checklist toolbar](getting-started.md#add-features-to-a-browser-ide).

### Selections and history

Typing replaces every selection. Native input mirrors the primary range. Shift extends from each anchor.
Vertical moves retain preferred columns across short lines.
[Selection sets](text-model.md#selection-sets)

Undo from either editable pane. Typing a word creates one Undo step, even if you pause. A single space joins
the next word. Longer runs of spaces get their own step. Moving the caret, blur, commands, newline, paste, composition and
other edit origins break the group. One Undo removes a committed dead key. Undo/Redo reveal the caret.
[Shared history](workspace.md#transactions-and-history)

### Selecting lines in the gutter

Click a number to select the line, ending and folded body. Drag for whole lines, Shift+click to extend.
Each comparison pane numbers its own lines and leaves alignment gaps blank.

## Keyboard editing

`Mod` is Cmd on Apple and Ctrl elsewhere. The word modifier is Option on Apple and Ctrl elsewhere.
On French AZERTY, `Ctrl+:` toggles line comments and `Ctrl+;` opens quick fixes.
[Keyboard support](README.md#support-matrix)

`editor.keymap.getShortcuts(id)` returns the labels for active shortcuts on this platform,
including any bindings your app added.

The [default bindings](#default-key-bindings) list the keys installed by each control. In a writable pane,
Tab indents selected lines and Backspace in indentation removes a tab stop. In a read-only pane Tab moves
focus. Escape followed by Tab or Shift+Tab leaves the editor. With several selections the first Escape
keeps the primary range.

Up and Down retain the caret’s visual column across visible rows. Home alternates between the first
nonblank character and line start. Select Line includes the ending and extends on a second press.
Select Next Occurrence and Select All Occurrences resolve an empty selection to the word at the caret.
Scrolling by command leaves selections in place. Undo Caret restores the previous selection until the
next edit.

Move Line keeps the selection with its text. Copy Line selects the copy. Delete Lines keeps the caret’s
column where the surviving line allows it. Inserting a sibling of a collapsed block uses the header’s
indentation. The language’s Enter rule can indent the new line inside a block before its closing delimiter.

### Go to Line

Go to Line calls `requestLine` with the current line number (starting at 1), the line count and an
abort signal. Return a line number or `undefined`, directly or in a promise. The editor ignores a late
reply if the selection, revision or mounted editor has changed.

### Pointer selection

Shift+click extends the primary selection. Alt+click toggles a caret and Alt+drag adds a range.
Double-click selects a word, triple-click a line, four clicks the document. Shift+Alt+click
selects a column from the caret. Further Shift+Alt+clicks move the opposite corner.
Shift+Alt+drag or a middle-button drag starts a rectangle where you press. The editor includes each
visible row that reaches the starting column. If every row is shorter, it places a caret at each line ending.

## Clipboard and text drag

Copy joins selections in order with LF. Carets alone copy distinct whole lines, including folded bodies
and endings. Cut takes one Undo. Paste editor-marked lines at a caret to insert above and keep its column.

Matching line and selection counts distribute one line per range. Otherwise each gets the full text.
Endings follow the destination unless `pasteLineEndings` is `"preserve"`.

A drag between writable documents in the same workspace moves the text in one Undo. Ctrl
(Option on Apple), a read-only source or another workspace copies. Moves require the original
token, views and revisions. A drop selects the inserted text.

### Convert a structured paste

`editor.registerPasteHandler` prepares a conversion without editing. A read-only pane refuses paste.
Literal paste uses the current selection. Removing the handler cancels conversion.

`editor.captureInsertion()` returns `undefined` while busy, composing or read-only. Typing, selection
changes, a new capture or disposal can expire the target. Pass its `signal` to the converter. `insert(text)`
replaces all selections in one Undo step. For distinct replacements, pass one string per selection in order.
Empty entries delete their selections. An all-empty result consumes the target and returns `false`. Use
`cancel()` to discard it. [Table conversion](examples.md#table-conversion)

Read the custom format inside the paste event. Capture the insertion before starting an asynchronous conversion.

```ts
import type { TextEditor } from "sttropez/browser";

export function attachConvertedPaste(
    editor: TextEditor,
    convert: (html: string, signal: AbortSignal) => Promise<string>,
    report: (message: string) => void
): () => void {
    return editor.registerPasteHandler(data => {
        if (!data.types.includes("text/html")) return;
        const html = data.getData("text/html");
        return target => {
            if (html.length > 262_144) {
                target.cancel();
                report("Clipboard HTML exceeds the conversion limit.");
                return;
            }
            void (async () => {
                try {
                    const text = await convert(html, target.signal);
                    if (!target.isCurrent()) return;
                    if (text.length * target.selectionSet.ranges.length > 4_194_304) {
                        report("Converted text exceeds the insertion limit.");
                        return;
                    }
                    target.insert(text);
                } catch (error) {
                    if (!target.signal.aborted) report(String(error));
                } finally {
                    target.cancel();
                }
            })();
        };
    });
}
```

## Language configuration

Call `editor.configure({ language })` to change rules in one pane. Settings you omit keep their values.
During composition the call returns `refused` with reason `input-pending`. A disposed editor returns
`stale`. Read the resulting rules from `editor.settings().language`.

| Setting | Behavior |
| --- | --- |
| `tabSize`, `insertSpaces` | Width 1–256. Defaults to four spaces. Tab uses the next stop. Multiline indentation skips blank rows and includes folded text. |
| `lineComment`, `blockComment` | Supply a single-line marker or `{ open, close }`. Toggle removes one marker if every nonblank line has one, otherwise it inserts at common indentation. |
| `pairs`, `allowPair` | Default pairs are parentheses, brackets and braces. Supply distinct openers, or `[]` to disable. `allowPair` controls opening and surrounding text. |
| `enter` | Omit for a plain newline, use `"keep"` to copy indentation or supply a rule to add, remove or split indentation. The ending follows the local line, then the preceding line at EOF, then LF. |
| `tokenizer` | Color each line and carry a primitive state to the next. [Line tokenizer](viewport.md#color-lines-with-a-stateful-lexer) |
| `folds` | Discover folding ranges for this language. [Fold discovery](folding.md) |

A single-unit opener surrounds a selection or inserts its closer. Typing the tracked closer steps over it
once. Backspace between untouched delimiters removes both. For longer openers such as
`{ open: "/*", close: "*/" }`, typing the last character at a caret inserts the closer
when the next character permits pairing. The longest matching opener wins. Longer pairs support insertion only.
Composition inserts literal text.

## Running and binding commands

Bind a menu item to the pane that opened the menu. `editor.commands.run` checks availability again
when the user clicks. An unknown ID throws on a live editor, so use `editor.commands.get(id)` first
for commands that an optional feature installs.

```ts
import type { TextEditor } from "sttropez/browser";

export function undoMenuItem(editor: TextEditor) {
    const undo = editor.commands.get("undo");
    if (!undo) return;
    return { label: undo.label, enabled: undo.enabled, run: () => editor.commands.run(undo.id) };
}
```

Call `editor.commands.register(command, { keys, priority })` to add a command. Call the returned
function to remove it and its shortcuts, or pass an abort `signal` in the options.
For a host chord, choose a free sequence such as `editor.keymap.bind("Mod+k Mod+y", id)`.
`editor.keymap.unbind(keys)` clears those keys. Join modifiers with `+` and separate chord strokes with a space.
Use a character, a named editing or function key, or `Code:` followed by a physical key code.

- The keymap checks the normalized character first, then the physical binding such as `Code:BracketLeft`.
  Ctrl and Command punctuation use the key's layout mapping. For a symbol produced with Shift, an explicit
  physical binding takes precedence over dropping Shift. `Space` and `Plus` are literals.
- Your bindings default to priority 0, above built-in shortcuts. The highest priority wins. Ties go
  to the newest binding. If a command is disabled or returns `false`, the next binding gets a chance.
- Duplicate IDs and single-key/chord-prefix conflicts throw. Both strokes need the same control,
  selection and revision within 1.5 seconds.
- A host shortcut runs once per press. Set `repeat: true` to run it while the key is held. To share a shortcut with a toolbar, set
  `shared: true` and forward its event to that pane's `keymap.handle`.

## Edit intent and input recovery

`editor.onEditIntent(listener, signal?)` reports `beforeinput`, `compositionstart`, `paste` and `cut` before
handling. Use it to dismiss previews. A gesture may emit several events or make no edit.
To stop listening, call the returned function or abort the signal.

The editor reports refused edits and input conflicts on `editor.element`. Both events bubble within
the DOM root. Keep the listener until `editor.dispose()` returns so you can recover unfinished input.

```ts
import { inputConflictEvent, type TextEditor } from "sttropez/browser";
import type { DocumentId } from "sttropez";

export function ownInputRecovery(
    editor: TextEditor,
    validateAndRetain: (documentId: DocumentId, detail: unknown) => void
): () => void {
    const documentId = editor.view.documentId;
    const listeners = new AbortController();
    editor.element.addEventListener(inputConflictEvent, event => {
        validateAndRetain(documentId, (event as CustomEvent<unknown>).detail);
    }, { signal: listeners.signal });
    return () => {
        try { editor.dispose(); }
        finally { listeners.abort(); }
    };
}
```

`editRefusedEvent` gives the `documentId` and refusal reason (`read-only`).
`inputConflictEvent` carries the document ID, reason, `expectedRevision` and `attemptedText`.
Read the attempted UTF-16 range from `attemptedEdit`. The start of the native text window, `contextFrom`, can be zero even when the insertion targets a later position.
Validate event data before storage, omit unsuitable `cause` values and recheck the resource and revision
on recovery.

### Edit transforms

`editor.registerEditTransform` installs one synchronous transform and returns its removal function.
Return `undefined` to keep the proposed edit or replace it in original coordinates. An occupied
slot throws. `complete(applied)` runs after the commit attempt and notifications. Undo, Redo,
external writes and drops bypass the transform. [Snippet mirroring](language-features.md#completion)

### Bracket matching

`jump-to-bracket` checks at the caret, then just before it. Inside a pair it seeks the enclosing
closer, otherwise the next eligible bracket. A mismatch or exhausted budget leaves the caret in
place. Multi-caret jumps can share the result of `allowPair` for a delimiter during the command.
`bracketMatching: true` paints the match. Read `editor.bracketMatching.getSnapshot()` for
the primary caret and call `refresh()` when lexical rules change.

### View state, activity and limits

`editor.document()` reads the current document. `editor.caret()` returns the primary caret’s zero-based
line and column, UTF-16 offset and revision.

Restoring a retained view keeps its live selection. Pass `{ selection: "captured" }` to return to a
selection saved at the current revision. [View restoration](viewport.md#scrolling-and-saved-views)

Read `editor.getSnapshot().input` when the editor changes. During native composition it is
`"composing"`. While the app holds a captured insertion it is `"host-insertion"`. If the pane closes
or the input loses its view, `disabled` becomes true. Check `isEditorIdle(editor)` before switching
panes. [Interaction clocks](testing.md#measuring-an-interaction)

| Operation | Bound |
| --- | --- |
| Settled input window | 256 UTF-16 units per side and 2,048 selected units. Composition and noncancellable input can exceed it until commit. |
| Bracket scan | Defaults to 100,000 work units and 1,024 nesting levels. Both limits take positive safe integers. |

## Default key bindings

A space separates the two strokes of a chord. Features install their shortcuts when attached.
Popup shortcuts apply while the control is active. The registry lists `editor` as the owner of
these commands. Your app can [rebind them](#running-and-binding-commands).

<!-- default shortcuts -->

| Category | Command | Windows/Linux | Apple |
| --- | --- | --- | --- |
| Code actions | `code-actions.apply` | `Enter` | `Enter` |
| Code actions | `code-actions.dismiss` | `Escape` | `Escape` |
| Code actions | `code-actions.next` | `↓` | `↓` |
| Code actions | `code-actions.previous` | `↑` | `↑` |
| Code actions | `code-actions.show` | `Ctrl+.` | `Cmd+.` |
| Comparison | `comparison.next-change` | `F7` | `F7` |
| Comparison | `comparison.previous-change` | `Shift+F7` | `Shift+F7` |
| Completion | `completion.dismiss` | `Escape` | `Escape` |
| Completion | `completion.insert` | `Tab` | `Tab` |
| Completion | `completion.move-left` | `←` | `←` |
| Completion | `completion.move-right` | `→` | `→` |
| Completion | `completion.next` | `↓` | `↓` |
| Completion | `completion.page-next` | `PageDown` | `PageDown` |
| Completion | `completion.page-previous` | `PageUp` | `PageUp` |
| Completion | `completion.previous` | `↑` | `↑` |
| Completion | `completion.replace` | `Enter`, `Alt+Enter` | `Enter`, `Alt+Enter` |
| Completion | `completion.request` | `Ctrl+Space` | `Cmd+Space` |
| Completion | `snippet.choice-next` | `Alt+↓`, `Alt+Shift+↓` | `Alt+↓`, `Alt+Shift+↓` |
| Completion | `snippet.choice-previous` | `Alt+↑`, `Alt+Shift+↑` | `Alt+↑`, `Alt+Shift+↑` |
| Completion | `snippet.next` | `Tab` | `Tab` |
| Completion | `snippet.previous` | `Shift+Tab` | `Shift+Tab` |
| Diagnostics | `diagnostics.next` | `F8` | `F8` |
| Diagnostics | `diagnostics.previous` | `Shift+F8` | `Shift+F8` |
| Editing | `add-caret-above` | `Ctrl+Alt+↑` | `Cmd+Alt+↑` |
| Editing | `add-caret-below` | `Ctrl+Alt+↓` | `Cmd+Alt+↓` |
| Editing | `add-line-comment` | `Ctrl+K Ctrl+C` | `Cmd+K Cmd+C` |
| Editing | `block-comment` | `Alt+Shift+A` | `Alt+Shift+A` |
| Editing | `copy-line-down` | `Alt+Shift+↓` | `Alt+Shift+↓` |
| Editing | `copy-line-up` | `Alt+Shift+↑` | `Alt+Shift+↑` |
| Editing | `delete-backward` | `Backspace`, `Shift+Backspace` | `Backspace`, `Shift+Backspace` |
| Editing | `delete-forward` | `Delete` | `Delete` |
| Editing | `delete-lines` | `Ctrl+Shift+K` | `Cmd+Shift+K` |
| Editing | `delete-word-backward` | `Ctrl+Backspace`, `Ctrl+Shift+Backspace` | `Ctrl+Backspace`, `Ctrl+Shift+Backspace`, `Alt+Backspace`, `Alt+Shift+Backspace` |
| Editing | `delete-word-forward` | `Ctrl+Delete`, `Ctrl+Shift+Delete` | `Ctrl+Delete`, `Ctrl+Shift+Delete`, `Alt+Delete`, `Alt+Shift+Delete` |
| Editing | `go-to-line` | `Ctrl+G` | `Cmd+G` |
| Editing | `icons.pick` | `Alt+I` | `Alt+I` |
| Editing | `indent` | `Tab` | `Tab` |
| Editing | `indent-lines` | `Ctrl+]` | `Cmd+]` |
| Editing | `insert-line-above` | `Ctrl+Shift+Enter` | `Cmd+Shift+Enter` |
| Editing | `insert-line-below` | `Ctrl+Enter` | `Cmd+Enter` |
| Editing | `jump-to-bracket` | `Ctrl+Shift+\` | `Cmd+Shift+\` |
| Editing | `line-comment` | `Ctrl+/` | `Cmd+/` |
| Editing | `move-down` | `↓` | `↓` |
| Editing | `move-left` | `←` | `←` |
| Editing | `move-line-down` | `Alt+↓` | `Alt+↓` |
| Editing | `move-line-up` | `Alt+↑` | `Alt+↑` |
| Editing | `move-page-down` | `PageDown` | `PageDown` |
| Editing | `move-page-up` | `PageUp` | `PageUp` |
| Editing | `move-right` | `→` | `→` |
| Editing | `move-to-document-end` | `Ctrl+End` | `Cmd+End`, `Cmd+↓` |
| Editing | `move-to-document-start` | `Ctrl+Home` | `Cmd+Home`, `Cmd+↑` |
| Editing | `move-to-line-end` | `End` | `End`, `Cmd+→` |
| Editing | `move-to-line-start` | `Home` | `Home`, `Cmd+←` |
| Editing | `move-up` | `↑` | `↑` |
| Editing | `move-word-backward` | `Ctrl+←` | `Ctrl+←`, `Alt+←` |
| Editing | `move-word-forward` | `Ctrl+→` | `Ctrl+→`, `Alt+→` |
| Editing | `newline` | `Enter`, `Shift+Enter` | `Enter`, `Shift+Enter` |
| Editing | `outdent` | `Shift+Tab`, `Ctrl+[` | `Shift+Tab`, `Cmd+[` |
| Editing | `redo` | `Ctrl+Shift+Z`, `Ctrl+Y` | `Cmd+Shift+Z`, `Ctrl+Y` |
| Editing | `remove-line-comment` | `Ctrl+K Ctrl+U` | `Cmd+K Cmd+U` |
| Editing | `scroll-line-down` | `Ctrl+↓` | `Ctrl+↓` |
| Editing | `scroll-line-up` | `Ctrl+↑` | `Ctrl+↑` |
| Editing | `scroll-page-down` | `Alt+PageDown` | `Alt+PageDown` |
| Editing | `scroll-page-up` | `Alt+PageUp` | `Alt+PageUp` |
| Editing | `select-all` | `Ctrl+A` | `Cmd+A` |
| Editing | `select-all-occurrences` | `Ctrl+Shift+L` | `Cmd+Shift+L` |
| Editing | `select-down` | `Shift+↓` | `Shift+↓` |
| Editing | `select-left` | `Shift+←` | `Shift+←` |
| Editing | `select-line` | `Ctrl+L` | `Cmd+L` |
| Editing | `select-next-occurrence` | `Ctrl+D` | `Cmd+D` |
| Editing | `select-page-down` | `Shift+PageDown` | `Shift+PageDown` |
| Editing | `select-page-up` | `Shift+PageUp` | `Shift+PageUp` |
| Editing | `select-right` | `Shift+→` | `Shift+→` |
| Editing | `select-to-document-end` | `Ctrl+Shift+End` | `Cmd+Shift+End`, `Cmd+Shift+↓` |
| Editing | `select-to-document-start` | `Ctrl+Shift+Home` | `Cmd+Shift+Home`, `Cmd+Shift+↑` |
| Editing | `select-to-line-end` | `Shift+End` | `Shift+End`, `Cmd+Shift+→` |
| Editing | `select-to-line-start` | `Shift+Home` | `Shift+Home`, `Cmd+Shift+←` |
| Editing | `select-up` | `Shift+↑` | `Shift+↑` |
| Editing | `select-word-backward` | `Ctrl+Shift+←` | `Ctrl+Shift+←`, `Alt+Shift+←` |
| Editing | `select-word-forward` | `Ctrl+Shift+→` | `Ctrl+Shift+→`, `Alt+Shift+→` |
| Editing | `undo` | `Ctrl+Z` | `Cmd+Z` |
| Editing | `undo-caret` | `Ctrl+U` | `Cmd+U` |
| Find | `find.close` | `Escape` | `Escape` |
| Find | `find.in-selection` | `Alt+L` | `Alt+L` |
| Find | `find.insert-line-break` | `Ctrl+Enter` | `Cmd+Enter` |
| Find | `find.next` | `F3` | `F3` |
| Find | `find.open` | `Ctrl+F` | `Cmd+F` |
| Find | `find.previous` | `Shift+F3` | `Shift+F3` |
| Find | `find.query-next` | `Enter` | `Enter` |
| Find | `find.query-previous` | `Shift+Enter` | `Shift+Enter` |
| Find | `find.replace` | `Ctrl+H` | `Cmd+H` |
| Find | `find.replace-all` | `Ctrl+Alt+Enter` | `Ctrl+Alt+Enter` |
| Find | `find.replace-current` | `Enter` | `Enter` |
| Find | `find.toolbar-close` | `Escape` | `Escape` |
| Folding | `fold.collapse` | `Ctrl+Shift+[` | `Cmd+Shift+[` |
| Folding | `fold.expand` | `Ctrl+Shift+]` | `Cmd+Shift+]` |
| General | `navigation.definition` | `F12` | `F12` |
| General | `navigation.dismiss` | `Escape` | `Escape` |
| General | `navigation.next` | `↓` | `↓` |
| General | `navigation.open` | `Enter` | `Enter` |
| General | `navigation.page-down` | `PageDown` | `PageDown` |
| General | `navigation.page-up` | `PageUp` | `PageUp` |
| General | `navigation.previous` | `↑` | `↑` |
| General | `navigation.references` | `Shift+F12` | `Shift+F12` |
| Hover | `hover.dismiss` | `Escape` | `Escape` |
| Hover | `hover.inspect` | `Ctrl+K Ctrl+I` | `Cmd+K Cmd+I` |
| Rename | `rename.dismiss` | `Escape` | `Escape` |
| Rename | `rename.preview` | `Ctrl+Enter` | `Cmd+Enter` |
| Rename | `rename.start` | `F2` | `F2` |
| Rename | `rename.submit` | `Enter` | `Enter` |
| Signature help | `signature.dismiss` | `Escape` | `Escape` |
| Signature help | `signature.next` | `↓` | `↓` |
| Signature help | `signature.previous` | `↑` | `↑` |
| Signature help | `signature.request` | `Ctrl+Shift+Space` | `Cmd+Shift+Space` |

<!-- end default shortcuts -->
