# StTropez documentation

[Build a two-file editor](getting-started.md) or [find an import](api.md).

## Choose a task

- [Switch files and keep a draft](getting-started.md#switch-and-move-tabs)
- [Mount an editor in React](getting-started.md#mount-an-editor-in-react)
- [Add a tokenizer](getting-started.md#plug-in-a-standalone-tokenizer)
- [Find a keyboard shortcut](editor.md#keyboard-editing)
- [Save while typing continues](workspace.md#save-and-conflicts)
- [Connect a language server](language-server.md#use)

## Subjects

| Area | Guides |
| --- | --- |
| Embedding | [Getting started](getting-started.md) · [Packaging](packaging.md) · [Examples](examples.md) |
| Text and views | [Text model](text-model.md) · [Unicode](unicode.md) · [Editor](editor.md) · [Viewport](viewport.md) |
| Editing and review | [Controls](controls.md) · [Folding](folding.md) · [Search](search.md) · [Comparison](comparison.md) · [Workspace](workspace.md) |
| Providers | [Language server](language-server.md) · [Language features](language-features.md) |
| Contributing | [Architecture](architecture.md) · [Testing](testing.md) |

## Support matrix

The supported document size is **512,000 UTF-8 bytes**. Typing and scrolling are measured up to this size. Larger files may open with slower editing.

| Area | Supported | Outside scope | Requires host or device checks |
| --- | --- | --- | --- |
| Editing | UTF-16 edits, multiple selections, shared Undo, host language rules, bounded input and rows | Word wrap, rich-text editing | Touch selection, native Undo/Redo menus |
| Keyboard | French AZERTY, US QWERTY, US International, keyboard navigation and focus traversal | Other layouts, multi-character IMEs | Host shortcuts and device-specific keys |
| Clipboard and drag | Plain-text events, host conversion, captured transfers | General rich-document import | OS clipboard formats and permissions, cross-app drag images and tokens |
| Search and review | Literal and regex replacement, immutable baselines, editable comparisons, pane-local folds and aligned rows | General merge UI | Host review and retention policies |
| Recovery | Explicit teardown, cached-page retention, save conflicts and host-managed drafts | Persistent Undo across sessions, crash durability | Native app termination, back/forward cache across devices and browsers, host storage |
| Language | [LSP 3.17 subset](language-server.md#capabilities-and-supported-subset), JSON-RPC 2.0 over WebSocket, UTF-16 positions, prepare-rename, host URIs and custom messages | Full-text sync, save notifications, file operations and watching, change annotations, notebooks, formatting, semantic tokens, code lens, inlay hints, completion follow-up commands | Consuming server and deployment |
| Documentation display | Plaintext, code, host-approved links and a [Markdown subset](language-features.md#hover-and-documentation) with hash headings, horizontal rules and block quotes | Underlined headings, nested lists or quotes, tables, entities, reference or automatic links, provider HTML and embedded media | — |
| Presentation | English built-in controls, virtualized rows, minimap, decorations, grapheme navigation, local text geometry | Localized built-in controls, RTL caret and selection geometry, sticky scroll, bracket-pair coloring | Physical display latency, target fonts and constrained hardware |
| Distribution | Compiled modules, declarations, CSS and worker in an assets-only NuGet package | Managed editor runtime, consumer-time compilation | Production toolchain and deployed asset URLs |

Browsers decide whether Back restores a cached page. Check restoration on the devices your application supports.

## Glossary

### API conventions

Text ranges are half-open UTF-16 offsets. `[from, to)` includes `from` and ends just before `to`.
Read immutable state with `getSnapshot()`. In a `subscribe()` callback, read again. The returned
function unsubscribes. `dispose()` releases a mount. Its document can outlive it.
[Text coordinates](text-model.md#buffers-and-coordinates) · [Observables](workspace.md#observables)

Versioned edits, Reveal, Find and language actions return an `Outcome`. Branch on its `status`.

| Status | What the host can do |
| --- | --- |
| `done` | Read `value`. For Find, `queued` means the accepted command is waiting for results. |
| `stale` | Drop the reply. An explicit retry captures the current document or selection. |
| `refused` | Read `reason`. For example, a read-only document can accept navigation while refusing replacement. |
| `failed` | Report `error` with the action that failed. |

Malformed arguments can throw before a command starts. [Versioned edits](workspace.md#transactions-and-history) · [Find actions](search.md)

### Editing

| Term | Meaning |
| --- | --- |
| Resource | The host’s scope, resource and variant identify a file or value. Its workspace handle survives a label change. |
| Document | Panes with the same document ID share text and Undo. A revision identifies its text version. Storage has a separate version. |
| Tab | A host UI element that selects a document or panel. The host owns its identity and lifetime. |
| View | One set of selections, folds and scroll offsets for a document. |
| Capture | The target and inputs retained when an operation starts, including the checks needed to use its result. |
| Lease | Keeps the resource in the workspace until release. |
| Save ticket | A captured revision and its place in the document’s save queue. Settling the ticket lets the next write proceed. |
| Provider scope | A group of documents and requests that a host can release together. |
| Binding | The connection between a local document and the URI synchronized with a language server. |
| Connection epoch | Identifies one connection to the server. Reconnecting invalidates replies from the previous connection. |
| Generation | A counter identifying one version of a view, fold set or other owned state. |
| Command reservation | Associates incoming server edits with the host’s approval for one command until it finishes. |
