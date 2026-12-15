# Language server

`BrowserLspWorkspace` shares an LSP 3.17 connection across panes. It uses JSON-RPC 2.0 WebSocket text
messages, incremental sync and UTF-16 positions.
[LSP](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/) ·
[JSON-RPC](https://www.jsonrpc.org/specification)

## Use

Create one provider per workspace and server configuration. Set each document’s URI and language ID. Fetch
credentials on each connection.

```ts
import type { Workspace } from "sttropez";
import { BrowserLspWorkspace, openWebSocketTransport } from "sttropez/browser";

type ConnectionSettings = Readonly<{
    url: string;
    protocols?: string | readonly string[];
    preProtocolMessage?: string;
}>;

export function createLanguageProvider(
    workspace: Workspace,
    settings: (signal: AbortSignal) => Promise<ConnectionSettings>,
    onError: (error: Error) => void
) {
    return new BrowserLspWorkspace(workspace, {
        onError,
        async connect(signal) {
            const connection = await settings(signal);
            return openWebSocketTransport(connection.url, { ...connection, signal });
        }
    });
}
```

Attach features per pane and connect the provider when the host is ready. The host disposes the shared provider when its workspace closes.
[Feature controls](language-features.md)

```ts
import { attachEditorLanguage, type LspWorkspace, type TextEditor } from "sttropez/browser";

export function attachLanguage(
    editor: TextEditor,
    provider: LspWorkspace,
    onError: (error: unknown) => void
) {
    const language = attachEditorLanguage(editor, provider, { onError });
    void provider.connect().then(result => {
        if (result.status === "failed") onError(result.error);
    });
    return language;
}
```

### Run a local provider

Create one transport pair per connection attempt. Pass the client endpoint to the workspace and register
the responses your test needs on the server. Use `queueMicrotask` for ordered delivery, or supply a queue
your test advances explicitly. The scheduler takes `(delayMs, callback)` and returns a cancellation function. Advertise open/close and incremental changes so the client can open the document before hover. Disposing either endpoint closes both.

```ts
import { JsonRpcConnection, createRpcTransportPair, type RpcScheduler } from "sttropez/protocol";

export function localProvider(schedule: RpcScheduler) {
    const { client, server } = createRpcTransportPair(queueMicrotask);
    const peer = new JsonRpcConnection(server, { schedule });
    peer.onRequest("initialize", () => ({ capabilities: {
        textDocumentSync: { openClose: true, change: 2 }, hoverProvider: true,
        completionProvider: {}, positionEncoding: "utf-16"
    } }));
    peer.onRequest("textDocument/hover", () => ({ contents: "Inserts an unchecked task." }));
    peer.onRequest("textDocument/completion", () => [{ label: "New task", insertText: "- [ ] " }]);
    return { transport: client, dispose: () => peer.dispose() };
}
```

## Contract

### Open the connection

Pass the factory’s `AbortSignal` to credential lookup and transport opening. Disconnect, disposal or
deadline cancels the attempt. The workspace closes late transports. Each WebSocket text message carries one
JSON value. For authentication before initialization, set `preProtocolMessage` and handle the reply in the
factory.

Concurrent `connect()` calls share initialization, UTF-16 negotiation and synchronization.

Headless clients supply transport and a cancellable scheduler that defers zero-delay callbacks.
Set `rpc.timeoutMs` to change the feature request deadline (15 seconds by default). It includes host
preparation, document synchronization and waiting for the server.

`JsonRpcConnection` owns the transport and supports bidirectional calls, notifications and batches.
Cancellation rejects the call and releases its deadline. Validate immutable custom JSON results. Feature
decoders throw `ProtocolDecodeError` for malformed or unsupported data. Throw `RpcError` to return a
structured error.

### Negotiate features

Use the provider’s `features` option to limit the methods the client advertises during initialization.
Set `diagnostics: false` to disable push diagnostics. Read `provider.getSnapshot().clientFeatures`
to see what the client offers.

Call `provider.queryFeatureOptions(method, workspace.document(id))` to check what the server offers
for a particular document. This includes matching dynamic registrations. For example, the server must
advertise `prepareProvider: true` to support a separate check before renaming a symbol.

### Attach documents and synchronize edits

`scope.attachDocument(id)` retains one document. `setDocuments(snapshots)` retains a project, including
files with closed panes. Owners share one binding and lease per document. The last release closes it.
Pass an abort signal to cancel one custom request. Disposing the scope releases its documents and handlers.

Set `onDiagnosticReport(id, report)` on the provider for a project problems list. It follows workspace
documents with a language URI, including files without an editor. Each accepted report supplies `uri`, `freshness`, version and revision information, and `items`. Each item has a message, severity, wire range and placement. Use `from` and `to` only for placed items.
Edits and reconnects can change decoration placement without producing a new report.

Changing the URI or language ID expires replies. Reattach to open the new identity. Wire versions advance
across URI reuse on one connection and are distinct from local revisions. Loss of open/close or
incremental-change coverage closes the remote copy. Regaining coverage sends current text. An edit expires outstanding requests before synchronization. For sparse changes the client sends the ranges
from the end of the previous revision toward the start. For dense changes it can send a single replacement.

| Call | Guarantee |
| --- | --- |
| `scope.flush()` | Captured changes reached the wire. Changed revision, binding or sync capability rejects the wait. Analysis may follow. |
| `scope.captureProject()` | Synchronized document snapshots, line indexes and versions keyed by URI. |
| `scope.request(method, params?, { signal, timeoutMs }?)` | Synchronizes attached documents, or the workspace for an empty scope. A successful outcome carries the JSON reply. Cancellation or reconnect returns `stale`. An offline call returns `refused` with reason `disconnected`. The deadline includes synchronization and returns `failed` with RPC code −32098. |

`LspLineIndex` preserves LF, CRLF and bare CR. `at` rejects a position inside CRLF. `offsetAt` clamps
columns to line end and lines to EOF.

### Capabilities and supported subset


The client supports initialization, capability negotiation and dynamic registration, incremental sync,
cancellation and reconnect. Features include pushed diagnostics, completion and resolve, hover, definitions,
references, prepare-rename, workspace text edits, code actions, authorized commands, signature help, links,
colors, folds and occurrences. [Feature contracts](language-features.md) · [Folding](folding.md)

Registrations validate as a batch. Selectors use language, URI scheme and decoded path, with case-sensitive
globs.
`resolveTarget` authorizes and loads out-of-project URIs. Pass its `context.signal` to a custom request to cancel a load when its source expires.
For a server command, an edit outside the captured project needs the resolver's approval even when that file is open.

Use `scope.request` to send a custom request after document synchronization. Register incoming
notifications with `scope.onNotification`. The subscription follows reconnects until it or its scope
is disposed. The handler receives the server payload and connection epoch. Validate the payload
before acting on it.

### Commands and edit decisions

Offer the commands in `provider.commandNames()` when `provider.getSnapshot().commandAvailable` is true.
Refresh the menu if the connection closes, commands become unavailable or the snapshot’s
`registrationVersion("workspace/executeCommand")` changes. The server may have withdrawn a command.

Run a command with `language.serverCommands.run(name, args)` on the attachment returned by
`attachEditorLanguage`. The client advertises transactional text edits by default. To let a server
request edits during a command, set `applyEdit: true` on the provider and supply `reviewCommandEdit`
on the attachment. StTropez associates incoming edits with that command’s approval.

Moving the caret preserves standalone commands. Cancelling before send frees the reservation. After send,
edits lack a command ID. StTropez declines them until the matching reply arrives. While
`commandRequiresReconnect` is true, wait or call `provider.reconnect()` for a fresh command. Earlier edits
remain undoable.

### Disconnect, reconnect or shut down

Keep the project’s scope open for as long as you want the server to track its files.
Call `scope.attachDocument(id)` before the first connection. Dispose the scope when the project closes.

`provider.disconnect()` cancels pending calls but keeps document bindings. After a dropped connection,
call `provider.reconnect()` to send the current text of each attached document to a new session.
StTropez discards late replies from the old session, even if the same URI is open again.

For a planned server restart, wait for `shutdown()` to flush edits and send the shutdown and exit
messages before connecting again. Edits made during shutdown travel over the new connection.

```ts
import type { LspWorkspace } from "sttropez/protocol";

export async function reconnectProject(provider: LspWorkspace) {
    await provider.shutdown();
    return provider.connect();
}
```

Dispose the provider when the workspace closes. This releases its connection, calls, scopes and bindings.

### Limits and failures

Limits use UTF-16 units unless marked otherwise. Account for JSON escaping. The
[editor document limit](README.md#support-matrix) applies separately.

| Boundary | Limits |
| --- | --- |
| Workspace | 100 documents, 3 Mi units/file, 16 Mi total, 128 scopes |
| Registrations | 128, 64 Ki units of options each, 1 Mi aggregate |
| Concurrent work | 128 sync waits, 64 outgoing and 64 incoming RPCs. Queued document calls share the outgoing limit. |
| Deadlines | 15 s for opening and RPC, 120 s for command runner requests |
| Transport | 4 Mi units/message, 16 MiB estimated UTF-8 queued. Binary input closes with 4003, overflow with 4009. |
| JSON | Depth 64, batch length 128. `rpc.maxJsonNodes` defaults to `rpc.maxMessageUnits`. Detached host snapshots allow 100,000 plain values. |
| Selectors | 32 filters, 256 units/pattern, 16 alternatives totaling 1,024 units, 4,096-unit path |
| Commands | 128 names/provider or registration, 256 distinct combined, 256 units/name, 8,192 units of JSON arguments |
| Sync | Yields after 4 ms or 32 checkpoints across files. Encoding and sending one message are synchronous. |

Encoding or selector failures close the affected remote copy and call `onError`. Correct the revision,
change capabilities or reconnect to resync. Delivery is uncertain after transport failure.

## Host responsibilities

Supply credentials, transport settings and limits. Authorize URIs and commands, validate custom messages and
review edits. Retain request targets across awaits. Release scopes, handlers and leases on detach.
