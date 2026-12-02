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
    void provider.connect().catch(onError);
    return language;
}
```

### Run a local provider

Create one transport pair per connection attempt. Pass the client endpoint to the workspace and register
the responses your test needs on the server. Use `queueMicrotask` for ordered delivery, or supply a queue
your test advances explicitly. The scheduler takes `(delayMs, callback)` and returns a cancellation function. Advertise open/close and incremental changes so the client can open the document before hover. Disposing either endpoint closes both.

```ts
import { createRpcTransportPair, type RpcScheduler } from "sttropez/protocol";
import { JsonRpcConnection } from "sttropez/kernels";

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

<a id="transport-and-session"></a>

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

<a id="feature-capability-queries"></a>

### Negotiate features

`initialize` advertises supported methods and push diagnostics. Restrict with `features` or
`diagnostics: false`. Inspect `getSnapshot().clientFeatures`. `canRequest` checks static capabilities and
matching registrations. `queryFeatureOptions(method, document)` returns options. Pass a workspace document
snapshot or a session’s `{ uri, languageId }`. `requestDocument` synchronizes text. Prepare-rename requires
`prepareProvider: true`.

<a id="workspace-ownership-and-synchronization"></a>

### Attach documents and synchronize edits

`scope.attachDocument(id)` retains one document. `setDocuments(snapshots)` retains a project, including
files with closed panes. Owners share one binding and lease per document. The last release closes it.
`scope.cancel()` expires requests. `scope.dispose()` releases documents and handlers too.

Set `onDiagnosticReport(id, report)` on the provider for a project problems list. It follows workspace
documents with a language URI, including files without an editor. Each accepted report supplies `uri`, `freshness`, version and revision information, and `items`. Each item has a message, severity, wire range and placement. Use `from` and `to` only for placed items.
Edits and reconnects can change decoration placement without producing a new report.

Changing the URI or language ID expires replies. Reattach to open the new identity. Wire versions advance
across URI reuse on one connection and are distinct from local revisions. Loss of open/close or
incremental-change coverage closes the remote copy. Regaining coverage sends current text. Edits expire
requests before sync. Sparse updates send descending previous-revision ranges, dense updates can send one
spanning range.

| Call | Guarantee |
| --- | --- |
| `flush(handles)` | Captured changes reached the wire. Changed revision, binding or sync capability rejects the wait. Analysis may follow. |
| `synchronized(handle)`, `captureProject()` | Sent snapshot, line index and version for one binding, or synchronized captures by URI. |
| `requestDocument` | Flushes and checks binding, revision and relevant registrations. |
| `scope.request(method, params?, { signal, timeoutMs }?)` | Synchronizes attached documents, or the workspace for an empty scope. A successful outcome carries the JSON reply. Cancellation or reconnect returns `stale`. An offline call returns `refused` with reason `disconnected`. The deadline includes synchronization and returns `failed` with RPC code −32098. |
| `scope.captureBinding(binding, method?)` | Observes local text without retaining it. Closure, replacement, reconnect, relevant registration change or scope disposal expires the snapshot. |
| `isBindingCurrent` | Checks identity across edits. Check or map the revision to reuse a range. |

`LspLineIndex` preserves LF, CRLF and bare CR. `at` rejects a position inside CRLF. `offsetAt` clamps
columns to line end and lines to EOF.

### Capabilities and supported subset


The client supports initialization, capability negotiation and dynamic registration, incremental sync,
cancellation and reconnect. Features include pushed diagnostics, completion and resolve, hover, definitions,
references, prepare-rename, workspace text edits, code actions, authorized commands, signature help, links,
colors, folds and occurrences. [Feature contracts](language-features.md) · [Folding](folding.md)

Registrations validate as a batch. Selectors use language, URI scheme and decoded path, with case-sensitive
globs by default. For host URI paths use `pathForUri` and rebind or reconnect when it changes.
`resolveTarget` authorizes and loads out-of-project URIs. Pass its `context.signal` to a custom request to cancel a load when its source expires.
For a server command, an edit outside the captured project needs the resolver's approval even when that file is open.

Use `scope.request` and `notify` for custom messages. `onRequest` and `onNotification` survive reconnect
until removed or disposed. Lifecycle and sync methods are reserved. Authorize the request and resource.

```ts
import {
    RpcError,
    type JsonValue,
    type LspRequestContext,
    type LspWorkspaceScope
} from "sttropez/protocol";

type ReadResult = Readonly<{ value: JsonValue; isCurrent: () => boolean }>;

export function registerResourceContext(
    scope: LspWorkspaceScope,
    read: (resource: string, context: LspRequestContext) => Promise<ReadResult>
) {
    return scope.onRequest("host/resourceContext", async (params, context) => {
        if (params === null || typeof params !== "object" || Array.isArray(params)
            || !("resource" in params)
            || typeof params.resource !== "string" || params.resource.length > 4096) {
            throw new RpcError(-32602, "Expected a bounded resource identifier.");
        }
        const result = await read(params.resource, context);
        if (!context.isCurrent() || !result.isCurrent()) {
            throw new RpcError(-32801, "Captured resource changed.");
        }
        return result.value;
    });
}
```

### Commands and edit decisions

Show `provider.commandNames()` while `commandAvailable`. Discard choices on disconnect, loss of availability
or a change to `registrationVersion("workspace/executeCommand")`: the new server registration may authorize a different set.

`workspaceEdits: true` enables transactional text edits. `applyEdit: true` also receives edits during a
command. Supply `reviewCommandEdit` on the editor language attachment. To review a raw command, call the reservation’s `dispose()` in `finally` so the next command can run. Use an independent `scope.request` only for commands that cannot send workspace edits. The reservation associates an incoming edit with the approval for its initiating command.

Moving the caret preserves standalone commands. Cancelling before send frees the reservation. After send,
edits lack a command ID. StTropez declines them until the matching reply arrives. While
`commandRequiresReconnect` is true, wait or call `provider.reconnect()` for a fresh command. Earlier edits
remain undoable.

### Disconnect, reconnect or shut down

`disconnect()` expires calls and keeps scopes and bindings. On `reconnect()` the client opens a new
session and sends current text for attached documents. A result from the old connection expires even
when the same URI is open again.

`shutdown()` flushes edits and sends shutdown/exit when ready. Edits during shutdown join the next
connection. Dispose the provider to release its connection, calls, scopes and bindings.

```ts
import type { DocumentId } from "sttropez";
import type { LspWorkspace } from "sttropez/protocol";

export async function reconnectProject(provider: LspWorkspace, document: DocumentId) {
    const scope = provider.createScope();
    try {
        scope.attachDocument(document);
        await scope.ensureConnected();
        await provider.shutdown();
        await scope.ensureConnected();
    } finally {
        scope.dispose();
    }
}
```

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
