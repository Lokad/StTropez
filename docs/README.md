# StTropez documentation

[Build a checklist editor](getting-started.md) or [look up an export](api.md).
The [reference app](examples.md#host-workflows) shows how to review a save conflict in two browser tabs.

## Common tasks

- [Open the same file in two panes](getting-started.md#show-the-checklist-in-two-panes)
- [Close a tab without losing its draft](getting-started.md#close-a-tab-and-keep-its-draft)
- [Mount an editor in React](getting-started.md#mount-an-editor-in-react)
- [Highlight syntax with a tokenizer](getting-started.md#plug-in-a-standalone-tokenizer)
- [Find a keyboard shortcut](editor.md#default-key-bindings)
- [Save while typing continues](workspace.md#save-and-conflicts)
- [Connect a language server](language-server.md#connect-a-workspace)

## Subjects

| Area | Guides |
| --- | --- |
| Embedding | [Getting started](getting-started.md) · [Packaging](packaging.md) · [Examples](examples.md) |
| Text and views | [Text model](text-model.md) · [Unicode](unicode.md) · [Editor](editor.md) · [Viewport](viewport.md) |
| Editing and review | [Controls](controls.md) · [Inline value editors](value-editor.md) · [Folding](folding.md) · [Search](search.md) · [Comparison](comparison.md) · [Workspace](workspace.md) |
| Providers | [Language server](language-server.md) · [Language features](language-features.md) |
| Contributing | [Architecture](architecture.md) · [Testing](testing.md) |

## Support matrix

StTropez supports documents up to **512,000 UTF-8 bytes**. We measure typing and scrolling up to this
size. Larger files may open, but editing can be slower.

| Area | Supported | Outside scope | Requires host or device checks |
| --- | --- | --- | --- |
| Editing | UTF-16 edits, multiple selections, shared Undo, host language rules, a small input window around the caret | Word wrap, rich-text editing | Touch selection, native Undo/Redo menus |
| Keyboard | French AZERTY, US QWERTY, US International, keyboard navigation and focus traversal | Other layouts, multi-character IMEs | Host shortcuts and device-specific keys |
| Clipboard and drag | Plain-text events, custom paste handlers, drag and drop | General rich-document import | OS clipboard formats and permissions, cross-app drag images and tokens |
| Search and review | Literal and regex replacement, immutable baselines, editable comparisons, pane-local folds and aligned rows | General merge UI | Host review and retention policies |
| Recovery | Save conflicts, drafts stored by your app, page restoration from the browser cache | Persistent Undo across sessions, crash durability | Native app termination, back/forward cache across devices and browsers, host storage |
| Language | [LSP 3.17 subset](language-server.md#capabilities-and-supported-subset), JSON-RPC 2.0 over WebSocket, UTF-16 positions, prepare-rename, host URIs and custom messages | Full-text sync, save notifications, file operations and watching, change annotations, notebooks, formatting, semantic tokens, code lens, inlay hints, completion follow-up commands | Your server and transport |
| Documentation display | Plain text, code, host-approved links and a [Markdown subset](language-features.md#hover-and-documentation) with hash headings, horizontal rules and block quotes | Underlined headings, nested lists or quotes, tables, entities, reference or automatic links, provider HTML and embedded media | — |
| Presentation | English built-in controls, virtualized rows, minimap, decorations, grapheme navigation, local text geometry | Localized built-in controls, RTL caret and selection geometry, sticky scroll, bracket-pair coloring | Display latency, your fonts and slower devices |
| Distribution | Compiled modules, declarations, CSS and worker in an assets-only NuGet package | Managed editor runtime, consumer-time compilation | Production toolchain and deployed asset URLs |

Browsers decide whether Back restores a cached page. Check restoration on the devices your application supports.

## API conventions

Text offsets count UTF-16 code units. A range `[from, to)` includes `from` and ends just before `to`.
See [Text coordinates](text-model.md#buffers-and-coordinates).

Call `getSnapshot()` to read immutable state. When `subscribe()` calls your listener, read the snapshot
again. Call the function returned by `subscribe()` to stop listening. See [Observables](workspace.md#observables).

Versioned edits, Reveal, Find and language actions return an `Outcome`. Branch on its `status`.

| Status | What the host can do |
| --- | --- |
| `done` | Read `value`. For Find, `queued` means the accepted command is waiting for results. |
| `stale` | Drop the reply. An explicit retry captures the current document or selection. |
| `refused` | Read `reason`. For example, a read-only document can accept navigation while refusing replacement. |
| `failed` | Report `error` with the action that failed. |

Malformed arguments can throw before a command starts. [Versioned edits](workspace.md#transactions-and-history) · [Find actions](search.md)

## Glossary

The **host** is the application that embeds StTropez. For example, your app can open two panes for
one file. The panes share a document and its Undo history. Each pane has its own view.
Calling `editor.dispose()` removes the editor from a pane. You can keep the document open.

| Term | Meaning |
| --- | --- |
| Resource | A file or other editable value. A [resource key](workspace.md#identities-and-snapshots) lets your app identify it even if its title changes. |
| Document | The text and edit history held in the workspace. A local revision tracks edits. A separate storage version identifies the saved copy. |
| Tab | A control in your app that selects a document or panel. Closing a tab can leave the document open. |
| View | One set of selections, folds and scroll offsets for a document. |
| Capture | The target and inputs recorded when an operation starts. A delayed reply can be discarded if its target has changed. |
| Lease | A temporary hold on a resource. Release the lease when you finish using it. |
| Save ticket | A captured revision and its place in the document’s save queue. Settling the ticket lets the next write proceed. |
| Provider scope | A group of documents and requests that a host can release together. |
| Binding | The connection between a local document and the URI synchronized with a language server. |
| Connection epoch | Identifies one connection to the server. Reconnecting invalidates replies from the previous connection. |
| Generation | A counter that changes when a view, set of folds or other state changes. |
