# Language features

Language features apply to individual panes. A read-only baseline can offer hover and navigation while its working pane offers
fixes. [Provider setup](language-server.md)

## Choose which controls to show

Set the document URI and language ID, then call `attachEditorLanguage(editor, provider)`.
The returned attachment gives you the controllers for that pane. Call `provider.connect()` when
your app is ready. Requests return `disconnected` until the connection opens and `unsupported` for
features the server doesn’t offer.

Set a feature to `false` to omit its controller. Set `control: false` to supply your own UI. Options declared
with `satisfies EditorLanguageOptions` preserve the enabled controller types. With runtime settings,
check that a controller exists before using it.

The controllers share one document binding. Supply `documents()` for cross-file
requests and `onError` for listener errors. Use `prepare(method, scope)` to send a custom request
after synchronization and before a language request. The method is the outgoing LSP method, including
resolve requests. Background link and swatch scans run once across panes and skip this callback.
Disposing the editor releases its attachment.

### Use a result in the right pane

Read `getSnapshot()` in `subscribe()` callbacks. Bind buttons to captured choices, which recheck document
and provider on invocation. Discard replies that have gone stale. `cancel()` dismisses the request.
[Command outcomes](README.md#api-conventions)

`lspRangeOffsets` maps UTF-16 positions, clamps long columns and keeps surrogate-half offsets exact. Invalid
lines, positions or reversed ranges fail validation.

## Diagnostics

The editor paints diagnostics sent by the server. `item.select()` reveals a diagnostic in this pane.
F8 and Shift+F8 select the next or previous problem, show its message and wrap at either end of the report.
Each `EditorDiagnostic` has UTF-16 offsets `from` and `to`, a message, severity, source and optional code and
tags. Severity 1–4 selects `.st-diagnostic-error`, `.st-diagnostic-warning`, `.st-diagnostic-information`
or `.st-diagnostic-hint`. A missing severity uses the error style. Tag 2 adds `.st-deprecated`.

For one pane, read `attachment.diagnostics.getSnapshot()`. While the server rechecks an edit,
`diagnosticsPending` is true and the editor moves existing marks with the text where possible.
Disconnecting clears the marks. For a project-wide Problems list, including closed panes, supply
[`onDiagnosticReport` on the provider](language-server.md#attach-documents-and-synchronize-edits).

A versioned report must match the synchronized document. StTropez keeps the previous report if a
new one is malformed or outdated. Only fresh, versioned diagnostics go to code actions.
The snapshot’s `unversionedDiagnostics` lists messages that lack a known version or a usable range.

Build a Problems list from the current marks. Each button retains the diagnostic it was created for.

```ts
import type { DiagnosticSnapshot } from "sttropez/browser";

export function showProblems(list: HTMLElement, snapshot: DiagnosticSnapshot) {
    list.replaceChildren(...snapshot.diagnostics.map(item => {
        const button = document.createElement("button");
        button.textContent = item.message;
        button.onclick = () => item.select();
        return button;
    }));
}
```

## Completion

The built-in list opens when you type a word or trigger character.
Set `completion: { automatic: false }` to open it only on request. For a custom list, set `completion: { control: false }`, position it at
`snapshot.anchor` and keep the item associated with each row.

```ts
import type { CompletionSnapshot } from "sttropez/browser";

export function completionButton(list: CompletionSnapshot, index: number) {
    const item = list.completionAt(index);
    if (!item) return;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = item.label;
    button.onpointerdown = event => event.preventDefault();
    button.onclick = () => item.accept("replace");
    return button;
}
```

Press Ctrl/Cmd+Space to request suggestions. StTropez compares the text before the caret
with each item’s `filterText`, ignoring case. If the server omits `filterText`, StTropez uses the label. Prefix matches appear first,
followed by matches elsewhere in the same text.
Each group keeps its `sortText` order. An empty query shows all items. The first row is selected
unless the provider sets `preselect`. Use arrows or Page keys to move, Enter to replace
the provider range, Tab to insert preserving the suffix and Escape to dismiss. Left and Right within a word keep
the list visible and request choices at the new caret. Old rows cannot edit while that request is pending.
Custom controls can use `status` and `reason` to explain why the list is empty.
`omittedCompletions` counts unsupported items.

An incomplete list stays visible during refresh. You can call `item.accept()` while the server is
resolving the item. Typing or changing the selection cancels a pending acceptance because the text
or replacement range may have changed. Undo removes the completion and its imports together.
Manual completion also works with a single-line selection or separate carets with identical replacement text.

Tab/Shift+Tab visit snippet stops, Alt+Up/Down cycles choices and Tab finishes at `$0`. Edits update linked
occurrences. Multiline text adopts local indentation and endings unless `insertTextMode: 1`.

## Hover and documentation

Rest the pointer on a symbol for 300 ms or press Ctrl+K Ctrl+I (Cmd on Apple).
The keyboard shortcut reveals the caret and keeps focus in the editor. Escape closes the card.
Diagnostics can appear before the symbol documentation. Marks awaiting fresh analysis show
“Awaiting recheck”.

Call `hover.request()` at the caret or pass `{ revision, offset }` for a specific location.
Use `"reuse"` as the second argument to share an existing lookup.

By default StTropez requests plain text. Set `markdownDocumentation: true` when creating the
`BrowserLspWorkspace` to request Markdown for hover and signature help. Completion requests plain text.
Pass `linkPolicy: { canOpenLink, openLink }` to `attachEditorLanguage` to control which links users can open.

Markdown supports paragraphs, emphasis, code spans and fences, flat lists, and inline links.
Use one to six hashes followed by a space for a heading. A line of three or more matching hyphens,
asterisks or underscores renders a horizontal rule, even directly below text. Prefix each quoted line
with `>` and use an empty `>` line between quoted paragraphs.
Tag a code block with the document’s exact `languageId` to use the pane’s
[line tokenizer](viewport.md#color-lines-with-a-stateful-lexer) in hover and signature help.

## Signature help

Signature help uses the caret position after the editor inserts paired delimiters.
Typing a comma clears the parameter highlight until the server replies. Use Up and Down to choose
an overload when the completion list is closed. The editor keeps that choice while the server
offers it and it accepts the active parameter.

Escape closes the top popup. Leaving the call, moving focus away or starting composition closes
signature help. Custom controls can read `signature` and `anchor` from the snapshot.

For a custom signature hint, extract the parameter span from the provider’s label.

```ts
import type { SignatureSnapshot } from "sttropez/browser";

export function currentParameter({ signature }: SignatureSnapshot) {
    if (!signature || signature.activeParameter === null) return;
    const range = signature.parameters[signature.activeParameter];
    return range && signature.label.slice(range.from, range.to);
}
```

## Navigation and target loading

Press F12 for a definition or Shift+F12 for references. A single result opens immediately.
For several results, choose a row in the [location chooser](controls.md#popup-behavior).
Hold Ctrl/Cmd while hovering to underline a symbol. Clicking with the same modifier reuses the lookup.

To exclude declarations, call `navigation.request({ kind: "references", offset, includeDeclaration: false })`.
A custom list can read `locationAt(index)` up to `count`. Calling `choice.open(present)` checks the
destination again. The chooser closes if the original selection or folds change.

### Open a file in another tab

Local results stay in the pane where you started, even if another pane shows the same file.
For other files, implement the `openDocument` callback in the `navigation` options.

| What your application does | What to return |
| --- | --- |
| Mounts an editor and lets StTropez move the caret | Return the destination editor or a promise for it. The chooser rechecks the choice when the promise resolves. |
| Opens the destination and positions the caret itself | Return `"presented"`. Return it synchronously if opening the tab disposes the original editor. The new tab can mount later. |
| Cannot open the destination | Return `undefined`. The chooser reports that the destination is unavailable. |

If the returned editor has a different document ID but the same URI, the chooser uses the line and
column from the captured text. A different URI or a refused reveal produces a notice.
A successful jump closes the chooser and records the origin for Back if you supplied `history`.

```ts
import { attachEditorLanguage, type TextEditor, type NavigationControllerOptions, type NavigationHistory } from "sttropez/browser";
import type { LspWorkspace } from "sttropez/protocol";

export function attachNavigation(editor: TextEditor, provider: LspWorkspace, history: NavigationHistory,
    openDocument: NonNullable<NavigationControllerOptions["openDocument"]>) {
    return attachEditorLanguage(editor, provider, { navigation: { history, openDocument } });
}
```

Supply participating snapshots in `documents`. For other URIs, the provider first looks for a unique open
workspace file. Only an unresolved URI reaches `resolveTarget(uri, context)`. Authorize it for the requested
operation and honor cancellation. Return `{ document: workspace.document(id) }` for a
matching workspace file, `{ text, languageId }` for a read-only string or `TextBuffer`, or `undefined` to
decline. Edits require matching version and permission. Supply `dispose()` for retained targets. Navigation
shares duplicate loads, runs four concurrently and validates the batch before display.

### Go back and forward

Create a history with `createNavigationHistory(workspace)` and call `history.capture(editor)` before lookup. Pass the clicked
offset for a pointer jump. Wrap the reveal in `origin.visit` and return whether it succeeded. A successful new
jump clears Forward. Read the available counts from `history.getSnapshot().back` and `.forward`.

Call `history.back(current, present)` or `history.forward(current, present)` with the editor being left.
Both restore the saved selection and scroll, mapped through edits. Pass `{ focus: true }` to resume typing.
Return the editor for the requested view from `present`. Both calls return `done` on success,
`refused` with reason `empty` or `busy`, or `stale` after disposal. Retry a busy request once the
current one finishes. History skips disposed views. Pass `undefined` for `current` when you have
no editor to record as a return position.

## Rename and workspace edits

Press F2 on a symbol. Enter applies the rename and Ctrl/Cmd+Enter previews it.
Set `rename.control.review` to `true` to preview on Enter. Enable a custom Apply button when
`preview.canApply` is true. To skip the preview in your own UI, call `rename.apply(name)`.

Supply a `documents` callback that returns snapshots of the files involved in the rename. The provider can also resolve
an eligible open resource or ask your application to authorize another target.

```ts
import type { RenameController, RenamePreview } from "sttropez/browser";

export async function reviewRename(
    rename: RenameController, name: string, approve: (preview: RenamePreview) => Promise<boolean>
) {
    const result = await rename.review(name);
    if (result.status !== "done") return result;
    const preview = result.value;
    if (await approve(preview)) return preview.apply();
    if (rename.getSnapshot().preview === preview) rename.cancel();
    return undefined;
}
```

`preview.readEdits(first, end)` returns paged excerpts and a total, or `undefined` on expiry. Approval
applies full edits. `documentChanges` takes precedence over `changes`. Unknown or duplicate targets, wrong
versions and overlapping edits reject the batch. Same-position inserts keep provider order. Undo from any
changed file reverts all.

## Code actions and commands

When the caret rests in an editable pane, a lightbulb marks a line with available code actions.
Click it or press Ctrl+. (Cmd+. on Apple) to open the same list. Set `codeActions: { hint: false }` to request fixes only on demand.

A read-only pane refuses server commands and code-action requests.

The quick-fix control lists actions for the selection. Arrows choose, Enter previews or
applies, Escape closes. `code-actions.show` reuses a diagnostic’s choices. A delayed fix edits its source while
typing stays in the newly focused field.

```ts
import type { CodeActionChoice, CodeActionController } from "sttropez/browser";

export async function chooseFix(
    actions: CodeActionController,
    choose: (items: readonly CodeActionChoice[]) => Promise<CodeActionChoice | undefined>
) {
    const list = await actions.request();
    if (list.status !== "done") return list;
    const choice = await choose(list.value);
    return choice?.apply();
}
```

Call `choice.apply()` to approve the action immediately. For a preview, await `choice.review()`.
If the result is `done`, use its `value` as the preview. Read excerpts with
`preview.readEdits(first, end)` and bind the Apply button to `preview.apply()`. Choosing a different
action cancels pending resolution. To require review in the built-in control, return `false` from
`codeActions.control.quickApply`.

Use the same `documents` callback for cross-file changes. StTropez applies the edits in one Undo step before
running the command. If the command requests more edits, review writable targets in
`reviewCommandEdit(request, context)`. Close the prompt when `context.onCancel` fires.
If the command fails, report files already changed. Users can save or undo those changes.

`codeActions.commandPolicy` receives the command and arguments. Return a server or local route,
or `null` to decline. For a menu, [run an advertised command](language-server.md#commands-and-edit-decisions).
A `done` outcome lists the changed documents.

## Document links

The editor underlines document links. Discovery and resolution need only the source document.
`linkAt(offset)` checks the current list before painted ranges.
`links.request()` gives choices with range, tooltip and optional target. Authorize the destination and
cancel navigation if focus leaves its pane.

```ts
import type { DocumentLinkChoice } from "sttropez/browser";

export function openLink(link: DocumentLinkChoice, intent: AbortSignal, visit: (uri: string) => void) {
    return link.open(uri => {
        if (!intent.aborted) visit(uri);
    });
}
```

Resolve updates the row in place. Keep its focus and invoke the updated choice on the next click. Completed
lists survive caret movement. Edits, a new request, revoked authority or disposal expire actions.

## Document colors

The picker shows swatches, opacity, formats and a preview. **Apply** commits the change in one
Undo step and returns focus to the editor. Escape dismisses the picker. You can inspect colors in
a read-only pane.

For a custom picker, pass channels in `[0, 1]` to `choice.presentations(rgba)`. Call
`colors.dismissPreview()` when the value changes. Use `format.apply()` for an immediate edit or
call `format.review()` first. On `done`, display the returned preview’s `notes` and bind Apply to
its `apply()` method. The `edits` field contains the full replacements. Changes to the text, selection,
folds, permissions or format invalidate the preview.

A host color button can open the built-in picker at the caret. Read its offset when the button is pressed.

```ts
import type { DocumentColorController } from "sttropez/browser";

export function editColor(colors: DocumentColorController, offset: number) {
    const mark = colors.colorAt(offset);
    return mark ? colors.openPicker(mark) : false;
}
```

## Occurrences

The editor highlights text, reads and writes reported for the current symbol. A caret inside a highlighted identifier reuses
the result. Edits, blur or provider changes clear it. Query with `intersect(from, to)`. Style
`.st-occurrence-text`, `.st-occurrence-read` and `.st-occurrence-write`.

To list writes in a selected range, query the current occurrence index.

```ts
import type { OccurrencesController } from "sttropez/browser";

export function writesInRange(occurrences: OccurrencesController, from: number, to: number) {
    return occurrences.intersect(from, to).filter(item => item.kind === "write");
}
```

## Folding

Pass the server’s fold ranges and freshness check to the requesting pane. The folding guide shows the adapter.
[Use provider folds](folding.md#language-server-discovery)

## Limits

Clients validate full replies before paging. Sizes count UTF-16 units.
[Session limits](language-server.md#limits-and-failures)

| Feature | Bound |
| --- | --- |
| Completion | Word fallback 2,048 units per side. Rebase up to 2,048 inserted units. `maxDocumentUnits` bounds snippet and plan. |
| Hover | 64 fragments, 8,192 units each, 128 per language tag, 16,384 combined |
| Documentation links | 8,192 per destination. After 16 nested levels display literal text. |
| Signature | 32 signatures, 64 parameters each. Label 4,096, documentation part 16,384, total 65,536. Advisory context 131,072, trigger 8. |
| Document links | 1,024 links. URI and tooltip 4,096 each, data 8,192, resolve payload 16,384. Display and opaque data each 65,536 total. |
| Colors | 1,024 marks, 64 formats, labels 4,096. Up to 32 additional edits/choice, 1,024 edits total. Insertion 16,384, combined text 65,536. |
| Edit excerpts | Title 128, removed and inserted text 256 each. Apply uses full replacements. |
| Occurrences | Delay 150 ms by default. Pending input wait up to 5 s. Reuse up to 4,096 identifier units. |

Completion `metrics()` times handlers. [Interaction clocks](testing.md#measuring-an-interaction)
