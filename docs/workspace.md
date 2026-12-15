# Workspace

A workspace keeps the text and Undo history of your open documents. Two panes can show the same
document with different selections and folds. Closing a pane can leave its document open.

## Open a file

Call `workspace.createTextResource` with a string or an immutable `TextBuffer`. To [mount an editor](getting-started.md#open-the-first-editor),
pass the document ID for a fresh view or keep a view like the one below to reuse when the pane reopens.

```ts
import { Workspace } from "sttropez";

export function openFile() {
    const workspace = new Workspace();
    const source = workspace.createTextResource({
        title: "Source",
        key: { scope: "project", resource: "source.ts", variant: "working" },
        text: "const value = 1;\n",
        serverVersion: "source-v1",
        uri: "project:source.ts",
        languageId: "typescript",
    });
    return { workspace, source, view: workspace.createDocumentView(source.documentId) };
}
```

## Identities and snapshots

In this example, the key identifies the working copy of `source.ts` in a project. Without a key,
each call creates a distinct resource, even when two files have the same title.

| To identify | Keep | When it changes |
| --- | --- | --- |
| A file across sessions | The resource key with its `scope`, `resource` and `variant` | Your app chooses the key independently of the display title. |
| An open document | `source.documentId` | Releasing and reopening a resource gives it a new ID. |
| The text you edited | The document revision | A change to the text advances the revision. |
| The saved copy | The server version | Storage supplies a version when you load or save. |

Keep both the document ID and revision when starting asynchronous work. If the reply belongs to
a particular pane, [check the original editor](#keep-a-delayed-reply-on-its-original-editor) as well.
`workspace.ownsDocumentView(view)` checks whether a view belongs to this workspace.

Read `workspace.document(id)` when the document is ready. If it may have closed, use
`workspace.observeDocument(id).getSnapshot()` and handle `undefined`. A snapshot keeps its text after
release. Read part of it through `snapshot.buffer`.

Use `workspace.setDocumentLanguage(id, pair)` to assign a URI and language ID. Pass `null` to remove them.
`workspace.documentForUri(uri)` requires exactly one ready, visible document with that URI.

### Inventory visibility

Set `visibility: "internal"` to keep a temporary resource out of the public document list.
Captures, leases, direct lookups and diagnostics can use it. Release it when you finish the review.

```ts
import { TextBuffer } from "sttropez";
import type { Workspace } from "sttropez";

export function createReference(workspace: Workspace, buffer: TextBuffer) {
    return workspace.createTextResource({
        title: "Reference",
        text: buffer,
        capabilities: { edit: [], save: false },
        visibility: "internal",
    });
}
```

### Document views

`createDocumentView` retains the resource and maps selections and folds while detached. `setSelection` and
`setSelections` replace ranges and reveal hidden targets. They return `false` for a stale revision or
unavailable view. Pass the initiating view when an edit specifies selections. Undo restores surviving views
and maps newer selections. [View state](viewport.md#scrolling-and-saved-views)

## Transactions and history

Choose the operation by how you calculated the edits.

| Operation | Coordinates and effect |
| --- | --- |
| `workspace.edit` | Pass sorted, disjoint UTF-16 ranges from one revision. |
| `workspace.transact` | Each step uses the text produced by the preceding step. An error rolls back all steps. |
| `workspace.editDocuments` | Submit one request per document with the same origin and history policy. Undo covers the whole batch. |
| `workspace.replaceText` | Replace the whole document with a string or `TextBuffer`. Choose `"record"` or `"reset"` for history. |

Check `result.status`. On `done`, `value` holds the new revision for a single edit or a list of document
IDs and revisions for a batch. For `replaceText`, read `value.changed` and `value.revision` to see
whether the text changed.

If `expectedRevision` differs from the current revision, the workspace returns `stale` and leaves the
text alone. On `refused`, check `result.reason` before retrying.

| Reason | When it occurs |
| --- | --- |
| `missing-document` | The edit or save targets an unknown document. Direct accessors require a live ID and throw for an unknown one. |
| `not-ready` | A pending save prevents adopting saved text. |
| `read-only` | The resource denies the requested edit origin. |
| `input-pending` | A pane is finishing input. Wait before retrying edits, replacements, Undo or Redo, even for edits made on the user’s behalf. |
| `history-empty` | There is no entry in the requested Undo or Redo direction. |
| `history-blocked` | A participating document has a different history entry or buffer. |

```ts
import type { DocumentId, TextEdit, Workspace } from "sttropez";

export function applyPeerBatches(
    workspace: Workspace, documentId: DocumentId, revision: number, batches: readonly (readonly TextEdit[])[]
) {
    return workspace.transact(documentId, tx => {
        for (const batch of batches) tx.edit(batch);
    }, { expectedRevision: revision, origin: "host", source: "peer", history: "record" });
}
```

For replacements and [adopting saved text](#install-an-existing-saved-version), pass the revision you
reviewed as `expectedRevision`. Use `"latest"` only if you intend to overwrite the current text.

`capabilities.edit` lists the allowed origins. Use `"human"` for
user input, `"agent"` for automated edits and `"host"` for application writes. A pane becomes read-only when
`"human"` is absent. `capabilities.save` controls persistence separately. On refusal, inspect the reason
before retrying. Equal text keeps its buffer and revision but can move the initiating selection.

### Selections across replacements

When you replace a whole file, selections follow unchanged text. Inside changed text, the workspace
clamps each endpoint to the new length and backs up if it would split a surrogate pair or CRLF.
Range edits use [affinity](text-model.md#position-maps-and-anchors). To update positions stored by your
app, use `change.mapSelections` or `change.mapViewOffset`.

### Linked Undo

Suppose a rename edits two files. You can undo the rename from either file. If you type in the
second file afterwards, undo that typing first. Undo and Redo check history order and permissions
in both files. `workspace.observeHistory` includes blocked entries.

```ts
import type { DocumentId, Workspace } from "sttropez";

export function prependPair(
    workspace: Workspace, left: DocumentId, right: DocumentId, prefix: string
) {
    if (left === right) throw new Error("Choose two different documents.");
    return workspace.editDocuments([left, right].map(documentId => ({
        documentId, expectedRevision: workspace.document(documentId).revision,
        origin: "host" as const, kind: "refactor" as const,
        edits: [{ from: 0, to: 0, insert: prefix }]
    })));
}

export function undoFrom(workspace: Workspace, documentId: DocumentId) {
    return workspace.undo({
        documentId, expectedRevision: workspace.document(documentId).revision
    });
}
```

Consecutive edits can share a group when origin, kind, group and views match. Selection or visible-fold
changes, Undo, Redo, save capture and acceptance seal it.

### Reset a draft

Reset clears Undo and Redo in every document linked by shared edits. Only the documents you target
change text. Even an empty edit can clear history without changing the revision.

```ts
import { textDifference, type DocumentId, type Workspace } from "sttropez";

export function reviewRollback(workspace: Workspace, id: DocumentId, draft: string) {
    const reviewed = workspace.document(id);
    const change = textDifference(reviewed.buffer, draft);
    return () => workspace.edit({
        documentId: id, expectedRevision: reviewed.revision, origin: "host",
        edits: change ? [change] : [], kind: "replace", history: "reset"
    });
}
```

The saved baseline survives reset. To replace it,
[adopt the saved version](#install-an-existing-saved-version).

### History limits

Each document retains up to 8,388,608 changed UTF-16 units and 1,000,000 selection ranges in history.
An oversized edit applies at an Undo boundary. Evicting a shared edit removes history through it in every participant.

## Loading and resource lifetime

Load the text before calling `workspace.createTextResource`. If the user closes the tab while the read
is pending, discard its reply. A live resource handle and `workspace.observeDocument(id)` return the
same document snapshot. Subscribe to `resource.metadata` for changes to permissions and save state.

A view keeps the document open. If a background operation needs the file after the last pane closes,
take a lease with `workspace.acquire(id)` and call `lease.dispose()` when the work finishes.

Call `workspace.release(id)` when your app has finished with the document. The workspace waits for
the last view and lease to close. Use `releaseLanguageUri: true` to free the URI immediately.
Set `discard: true` only after deciding to discard unsaved changes. New edits made while a lease
delays release can keep the document open.

### Keep a delayed reply on its original editor

Capture the original editor and document. Before displaying a reply, check the editor's lifetime, the
document revision and the host's cancellation signal.

```ts
import type { TextBuffer } from "sttropez";
import type { TextEditor } from "sttropez/browser";

export async function analyze<T>(
    editor: TextEditor, signal: AbortSignal,
    compute: (buffer: TextBuffer, signal: AbortSignal) => Promise<T>,
    display: (result: T) => void
) {
    const document = editor.workspace.observeDocument(editor.view.documentId);
    const source = document.getSnapshot();
    if (!source || signal.aborted || editor.signal.aborted) return;
    const result = await compute(source.buffer, signal);
    if (signal.aborted || editor.signal.aborted || !editor.workspace.ownsDocumentView(editor.view)) return;
    if (document.getSnapshot()?.revision === source.revision) display(result);
}
```

For work tied to a caret or selection, call `captureViewRequest(editor, options)` before the first await.
Omit `editOrigin` for reads. A change to the revision, selection, visible folds or edit authority expires
the capture. Disposing its editor aborts it even if another mount reuses the view.

`commit(operation)` consumes a live capture and returns `false` if it expired. Use `available` for host checks.
Cancel on dismissal. Release outside notification delivery. For a delayed close prompt, check the pane and
revision again when the user confirms.

## Save and conflicts

Suppose you press Save at revision 12 and type another line before storage replies. When the save
succeeds, revision 12 becomes the saved baseline. The new line stays in the editor as an unsaved change.

Call `workspace.captureSave(id)` each time the user presses Save. A `done` result gives you a ticket.
Call `ticket.run(write)` to write the captured text. The workspace calls your `write` function in
save order for each document, using the last acknowledged storage version.

```ts
import type { DocumentId, SaveResponse, SaveReview, SaveSubmission, Workspace } from "sttropez";

export async function save(workspace: Workspace, id: DocumentId,
    write: (submission: SaveSubmission) => Promise<SaveResponse>, review?: SaveReview) {
    const capture = workspace.captureSave(id, review);
    if (capture.status !== "done") return capture;
    return capture.value.run(write);
}
```

If the capture is refused, check for `missing-document`, `save-denied` or `input-pending`. In the last
case, wait for `resource.metadata.getSnapshot().inputPending` to clear across all panes of the document.
The workspace checks permission again before calling `write`.

### Handle the storage reply

Write `submission.text`. Have storage compare `submission.expectedServerVersion` with its current
version as part of the write. A separate read before the write leaves time for another writer to
intervene. If storage accepts every write, read the version immediately before each write and watch
for changes from other clients.

| What happened | What to return from `write` |
| --- | --- |
| Storage accepted the text | `{ kind: "saved", serverVersion }` with the new version. |
| Someone else saved first | `{ kind: "conflict", serverVersion }` with the competing version. [Review both copies](#retry-after-review) before retrying. |
| The reply was lost | Read the file again and return `{ kind: "unknown", serverVersion, storedValue }`. If the read fails, throw the error. |

For a lost reply, StTropez compares `storedValue` with the submitted text. An exact match confirms
the save, even if the user has typed since. Different text at a new storage version means a conflict.
Different text at the expected version leaves the write unconfirmed and `ticket.run` throws.

`ticket.run` returns a saved receipt or a conflict, releases the ticket in either case and rethrows
storage errors. A failure or conflict leaves the draft and baseline intact.

### When storage reformats the file

If storage changes the submitted text, include the saved text as `canonical` in the saved response.
StTropez updates the baseline and applies the formatted text in one Undo step if the revision
matches, the host has edit permission and input has finished. Set `applyCanonical: false` to update
only the baseline. The draft stays dirty until it matches the saved text.

The receipt gives you the submission, saved value, version and `canonicalApplied` flag.

### Save several files together

For a fixed set of files, call `captureSaves(ids)`. It reserves all files together or returns a refusal.
Pass those tickets to `runSaveBatch(tickets, write)`. It waits for their predecessors and calls storage once,
including for an empty batch. Each submission carries its `documentId`. Return a map keyed by the supplied
submission objects. Results follow ticket order and report `saved`, `conflict` or `failed` per file.

A host that sequences its own storage writes can call `ticket.settle(response)`. Await the result because an
earlier capture may be pending. Use `{ kind: "failed", error }` for a failed write or `{ kind: "abandoned" }`
for an unused capture. The first call to `settle` or `run` consumes the ticket.

```ts
import { runSaveBatch, type SaveSubmission, type SaveTicket } from "sttropez";

export function saveProject(tickets: readonly SaveTicket[], put: (files: readonly SaveSubmission[]) => Promise<string>) {
    return runSaveBatch(tickets, async files => {
        const serverVersion = await put(files);
        return new Map(files.map(file => [file, { kind: "saved" as const, serverVersion }]));
    });
}
```

### Retry after review

[Compare the competing copy with the draft](comparison.md#choose-the-baseline). Keep the document ID,
local revision and storage version you showed the user. If they approve overwriting that copy, pass
`{ revision, serverVersion }` to `workspace.captureSave(id, review)`. A new edit or an outstanding
save ticket makes the review stale. If someone else saves again, repeat the review.

### Install an existing saved version

If the user chooses the saved copy, call `workspace.adoptSaved` for one document or
`workspace.adoptSavedDocuments` to update several together. Supply the saved text, storage version and
history policy. After a delayed read, pass the revision you reviewed. An unfinished save or load
or a stale revision blocks the update. Replacing unsaved text requires host edit permission.

Listeners see the updated baseline, text, views and clean state together. Choose `"record"` to let
Undo restore the draft against the new baseline. Identical text keeps its buffer and revision.
Choose `"reset"` to clear [linked history](#linked-undo) even if the text is identical.

## Draft recovery

Record the persistent resource key and captured revision with each draft. On write or discard, compare the
previous storage token so a peer’s newer draft survives. Notify open tabs after storage commits.

Show a recovered draft beside the loaded file. On confirmation, check identity, revision, server version
and permission again. Restore in one Undo step against the saved baseline. Before closing, check unsaved
edits, pending input, composition and unfinished requests. Store rejected input separately.
[Input recovery](editor.md#edit-intent-and-input-recovery)

## Observables

A subscription added during delivery starts with the next publication. A closed controller rejects new subscriptions.
Changed snapshots are readable before delivery. Unchanged snapshots retain identity. `onDocumentChange`
reports every revision with edits in prior-revision coordinates. Use `source` to avoid echoing peer writes.

```ts
import type { TextEdit, Workspace } from "sttropez";

export function forwardEdits(workspace: Workspace, uri: string,
    send: (revision: number, edits: readonly TextEdit[]) => void, close: () => void) {
    const document = workspace.documentForUri(uri);
    if (!document) return;
    return workspace.onDocumentChange(document.documentId, (change, afterDelivery) => {
        if (change.source === "peer") return;
        afterDelivery(() => send(change.previousRevision, change.edits));
    }, afterDelivery => afterDelivery(close));
}
```

Snapshot, document change and release listeners receive `afterDelivery(work)`. Use it to write after
the current command finishes. A one-shot listener can unsubscribe itself and queue work in the same callback.
Unsubscribing outside the listener cancels its pending work. Follow-up chains allow 256 callbacks.
For host-only rendering, a microtask can also run after delivery. Check the mount’s abort signal in that callback.
Closing a view or releasing a lease inside a listener takes effect after the current command.

`batch(action)` groups notifications. Writes survive exceptions. Captured
callbacks run once in order. For atomic writes use `editDocuments`.

```ts
import type { DocumentId, Workspace } from "sttropez";

export function restrictPair(workspace: Workspace, first: DocumentId, second: DocumentId): void {
    // Resolve both targets before changing either one.
    workspace.resource(first);
    workspace.resource(second);
    workspace.batch(() => {
        workspace.setCapabilities(first, { edit: [], save: true });
        workspace.setCapabilities(second, { edit: [], save: true });
    });
}
```

## Close a workspace

Check permissions and storage versions before writing. Validate recovered data and confirm before
discarding a draft. Release subscriptions, views and leases on close.
Undo history lasts for the workspace session. [Durability limits](README.md#support-matrix)
