# Editor

Editors on the same document share text and Undo. Each view has its own carets, folds and scroll.

## Use

Load the stylesheet, size the container and pass a document id or a retained view. The view keeps its selection, folds and scroll when remounted.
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

On detach, store `captureView()` by document and view. Dispose the view when its owner closes.

## Contract

### Mounting and presentation

Mount by document ID. The editor owns the view it creates. Dispose the editor when its pane closes or
switches documents. Disposing an editor expires pending input and releases everything attached to that editor. `ariaLabel` defaults to the document title.

Set `readOnly: true` at mount for navigation, copy and Find. This protects one pane, including a review baseline. Revoke the resource’s edit capability to protect every pane and host edit. Remount to change the pane option. Use `configure()`
and `settings()` for display and editing options.
[Viewport settings](viewport.md#viewport-settings) · [Character warnings](unicode.md#character-warnings)

`getSnapshot()` and `subscribe()` report focus, composition, disabled state and `readOnly`.
`editor.focus()` resumes typing without scrolling. Disabled input cannot take focus.

### Reveal a destination

`reveal` takes zero-based `{ line, column }`, directed `{ start, end }` or ordered `{ revision, from, to }`
UTF-16 coordinates. Omit `to` to reveal a single offset. It clamps integers, opens folds and scrolls.

```ts
import type { TextEditor } from "sttropez/browser";

export function openProblem(editor: TextEditor, revision: number, from: number, to: number) {
    return editor.reveal({ revision, from, to }, { select: true, focus: true });
}
```

Select and focus are opt-in, including in read-only panes. `align` accepts `"nearest"`,
`"center-if-outside"`, `"start"` or `"center"`. A `done` outcome carries the clamped range. A changed revision or closed view returns `stale`. During composition or another active input operation, the view returns `refused` with reason `view-unavailable`.

### Input and host commands

Keyboard moves and column selections finish before the next input. A following paste has its own Undo step.
While a pane holds composition, a captured insertion or Replace All, it owns input for the document.
Typing in that pane can interrupt its own replacement. Forward user edits and Undo directly to
the workspace and handle `input-pending` on refusal.
Save capture checks the same hold. Use `isEditorIdle(editor)` for a command on one pane.
Listen for `inputConflictEvent` to recover text rejected by an edit or host transform.
[Host example](getting-started.md#add-features-to-a-browser-ide)

### Selections and history

Typing replaces every selection. Native input mirrors the primary range. Shift extends from each anchor.
Vertical moves retain preferred columns across short lines.
[Selection sets](text-model.md#selection-sets)

Undo from either editable pane. Typing groups by word across pauses. One space joins the next word,
longer runs get their own step. Moving the caret, blur, commands, newline, paste, composition and
other edit origins break the group. One Undo removes a committed dead key. Undo/Redo reveal the caret.
[Shared history](workspace.md#transactions-and-history)

### Selecting lines in the gutter

Click a number to select the line, ending and folded body. Drag for whole lines, Shift+click to extend.
Each comparison pane numbers its own lines and leaves alignment gaps blank.

### Keyboard editing

`Mod` is Cmd on Apple and Ctrl elsewhere. The word modifier is Option on Apple and Ctrl elsewhere.
`editor.keymap.getShortcuts(id)` returns platform-specific display labels for the active shortcuts, including host bindings.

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

Go to Line passes `requestLine` one-based `currentLine`, `lineCount` and an abort signal.
Return a line or `undefined`, directly or in a promise. Selection, revision or mount changes expire it. On French AZERTY, `Ctrl+:` toggles line comments and `Ctrl+;` opens fixes.
[Keyboard support](README.md#support-matrix)

### Pointer selection

Shift+click extends the primary selection. Alt+click toggles a caret and Alt+drag adds a range.
Double-click selects a word, triple-click a line, four clicks the document. Shift+Alt+click
selects a column from the caret. Further Shift+Alt+clicks move the opposite corner.
Shift+Alt+drag or middle-drag starts at the press. The editor includes each visible row that reaches the start of the rectangle. If every row is shorter, it places a caret at each line ending.

### Clipboard and text drag

Copy joins selections in order with LF. Carets alone copy distinct whole lines, including folded bodies
and endings. Cut takes one Undo. Paste editor-marked lines at a caret to insert above and keep its column.

Matching line and selection counts distribute one line per range. Otherwise each gets the full text.
Endings follow the destination unless `pasteLineEndings` is `"preserve"`.

A drag between writable documents in the same workspace moves the text in one Undo. Ctrl
(Option on Apple), a read-only source or another workspace copies. Moves require the original
token, views and revisions. A drop selects the inserted text.

### Convert a structured paste

`registerPasteHandler` prepares a conversion without editing. A read-only pane refuses paste.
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

### Language configuration

`configure({ language })` changes the supplied rules on one pane. Other language settings carry over. During composition it returns `refused` with reason
`input-pending`. A disposed editor returns `stale`. Read resolved rules from `editor.settings().language`.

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

### Running and binding commands

Bind menu items to their pane and argument. `commands.run` rechecks availability and throws for an
unknown id on a live editor. Use `commands.get(id)` when a command belongs to an optional attachment.

```ts
import type { TextEditor } from "sttropez/browser";

export function undoMenuItem(editor: TextEditor) {
    const undo = editor.commands.get("undo");
    if (!undo) return;
    return { label: undo.label, enabled: undo.enabled, run: () => editor.commands.run(undo.id) };
}
```

`commands.register(command, { keys, priority })` returns a function that removes the command and its shortcuts. Pass `signal` in the same options to remove them when a host feature closes.
For a host chord, choose a free sequence such as `editor.keymap.bind("Mod+k Mod+y", id)`.
`keymap.unbind(keys)` clears those keys. Join modifiers with `+` and separate chord strokes with a space.
Use a character, a named editing or function key, or `Code:` followed by a physical key code.

- The keymap checks the normalized character first, then the physical binding such as `Code:BracketLeft`.
  Ctrl and Command punctuation use the key's layout mapping. For a symbol produced with Shift, an explicit
  physical binding takes precedence over dropping Shift. `Space` and `Plus` are literals.
- Host priority defaults to 0, above built-ins. Highest wins, newest wins ties, so a host can override one shortcut without removing its fallback. Disabled or declined
  commands (`false`) fall through.
- Duplicate IDs and single-key/chord-prefix conflicts throw. Both strokes need the same control,
  selection and revision within 1.5 seconds.
- A host shortcut runs once per press. Set `repeat: true` to run it while the key is held. To share a shortcut with a toolbar, set
  `shared: true` and forward its event to that pane's `keymap.handle`.


### Edit intent and input recovery

`editor.onEditIntent(listener, signal?)` reports `beforeinput`, `compositionstart`, `paste` and `cut` before
handling. Use it to dismiss previews. A gesture may emit several events or make no edit. Call the returned function or abort its signal.

The editor reports refused edits and input conflicts on `editor.element`. Keep the listener through disposal to capture unfinished input. Both events bubble within the DOM root.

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

`registerEditTransform` installs one synchronous transform and returns its removal function.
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

Restoring a retained view keeps its live selection. Pass `{ selection: "captured" }` to return to a selection saved at the current revision. Subscribe to the editor and read `getSnapshot().input`. It is `"composing"` during native composition and `"host-insertion"` while a host owns a captured insertion. `disabled` becomes true when the input loses its view or the pane closes. Use `isEditorIdle(editor)` before switching panes.
[View restoration](viewport.md#scrolling-and-saved-views) · [Interaction clocks](testing.md#measuring-an-interaction)

| Operation | Bound |
| --- | --- |
| Settled input window | 256 UTF-16 units per side and 2,048 selected units. Composition and noncancellable input can exceed it until commit. |
| Bracket scan | Defaults to 100,000 work units and 1,024 nesting levels. Both limits take positive safe integers. |

### Default key bindings

Each command below has the registry owner `editor`. A space between strokes denotes a chord. Features
install their bindings when attached. Popup commands act while their control is active. Hosts can rebind them.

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

## Host responsibilities

Bind commands to their pane. Submit revision-checked edits after notifications. Dispose the editor
on detach. [React mounting](getting-started.md#mount-an-editor-in-react)
