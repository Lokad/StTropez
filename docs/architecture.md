# Architecture

The editor runs in the browser. The workspace and language protocol can also run without a DOM.
The [reference app](../examples/reference/main.ts) brings the three layers together.

## Dependency direction

```mermaid
flowchart TD
    Host[Host application] --> Browser[src/browser]
    Host --> Protocol[src/protocol]
    Host --> Core[src/core]
    Browser --> Protocol
    Browser --> Core
    Protocol --> Core
```

The arrows show imports. The three library directories are [`src/browser`](../src/browser),
[`src/protocol`](../src/protocol) and [`src/core`](../src/core). The [playground](../examples/demo)
and [reference app](../examples/reference) use the public API. The [test hosts](../tests/fixtures)
exercise specific features and framework integrations.

## What each layer can import

| Layer | Owns | Can use |
| --- | --- | --- |
| Core | Text, positions, documents, transactions and history | Core |
| Protocol | JSON-RPC/LSP, sync and regex-worker messages | Core, injected transport and scheduler |
| Browser | DOM, input, rendering, controls and transports | Library modules and browser APIs |
| Host | Application UI, services and storage | Public entries and host dependencies |

Core and protocol compile against ES2022 without DOM, Node or ambient package types. Only `src/` contributes
to the runtime. [Public entries](api.md)

## What survives when a pane closes?

Disposing an editor releases its DOM, input handlers and layout. If you kept the document view, it
retains its selection and folds. The workspace keeps the document’s revisions, permissions and Undo
history until you release the resource. A shared language provider can keep the document synchronized
even when all its panes are closed.
[Input and recovery](editor.md) · [Transactions](workspace.md#transactions-and-history)

### Identity and asynchronous work

A save needs the resource and its storage version. An edit needs the document ID and revision.
A reply for a particular pane also needs the original editor. If the user switches tabs while waiting,
a reply must never target whichever pane happens to have focus.
[Handle a delayed reply](workspace.md#keep-a-delayed-reply-on-its-original-editor)

### Snapshots and notification delivery

`getSnapshot()` retains its immutable value until the store changes. Subscribe to the field you display. The
workspace builds its inventory on demand. Schedule writes after notification delivery.
`workspace.onDocumentChange` reports individual edits. [Observables](workspace.md#observables)

## DOM and framework ownership

Give the editor an empty container. Keep host controls outside it except at explicit mount points.
An [inline value editor](value-editor.md) gives the host a popup root and, optionally, a separate
shadow root per preview. Only change their contents. Release each mount on its own abort signal.

In React, mount with a stable ref, run commands in handlers and use effects for listeners.
[React example](getting-started.md#mount-an-editor-in-react)

## What costs time and memory?

The editor keeps a small window of text around the caret and draws only the visible rows plus a
margin. An edit near the top can change syntax all the way to the end of the file.
Large edit batches, full-text exports, search and comparison can visit the whole document.
Listing resources can visit the whole workspace. Caches, Undo history and retained text take memory.

Measure startup, input handling and visible updates separately. When checking a frame, look at the
text, syntax colors, selection and gutter together.
[Interaction clocks](testing.md#measuring-an-interaction) · [Testing](testing.md)
