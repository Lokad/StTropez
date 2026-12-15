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

### Mutable state and lifetime

The resource owns revisions, permissions and history. Each document view keeps its selections and folds when
detached. The mounted editor owns native input, layout and the caret. A provider owns its
connection and synchronized documents. The host owns state shared across mounts.
[Input and recovery](editor.md) · [Transactions](workspace.md#transactions-and-history)

### Identity and asynchronous work

Capture a resource and server version for Save and a document revision for an edit. A pane request belongs
to the issuing editor. Dispose the editor when the host replaces its pane. [Handle a delayed reply](workspace.md#keep-a-delayed-reply-on-its-original-editor)

### Snapshots and notification delivery

`getSnapshot()` retains its immutable value until the store changes. Subscribe to the field you display. The
workspace builds its inventory on demand. Schedule writes after notification delivery.
`workspace.onDocumentChange` reports individual edits. [Observables](workspace.md#observables)

### DOM and framework ownership

Give the editor an empty container. Keep host controls outside it. In React, mount with a stable ref, run
commands in handlers and use effects for listeners.
[React example](getting-started.md#mount-an-editor-in-react)

### What costs time and memory?

Typing and scrolling bound the input context and rendered fragments. An edit near the start can invalidate
syntax through EOF. Large edit batches, full-text exports, resource listings, search and diff can visit the
full input. Retained text, caches and history cost memory. Measure startup, handler time and visible
completion separately. Check text, syntax, selection and gutter together.
[Interaction clocks](testing.md#measuring-an-interaction) · [Testing](testing.md)
