# Public API index

Import a name from the entry above its table. Each entry includes TypeScript declarations in the package.
Follow a name to its source, or use Go to Definition in your project to open the installed declaration.

## `sttropez`

Declarations start at `index.d.ts` in the assets directory.

| Export | Kind | Purpose |
| --- | --- | --- |
| [`Affinity`](../src/core/positions.ts) | type |  |
| [`AfterDelivery`](../src/core/observable.ts) | type | Queue work from the active listener for after the synchronous command and its notifications. |
| [`anchoredRange`](../src/core/positions.ts) | function |  |
| [`AnchoredRange`](../src/core/positions.ts) | interface |  |
| [`BatchEditResult`](../src/core/workspace.ts) | type | Success carries one resulting revision per document, in request order. |
| [`BracketMatchOptions`](../src/core/bracket-matching.ts) | interface |  |
| [`BracketMatchResult`](../src/core/bracket-matching.ts) | interface |  |
| [`BufferChange`](../src/core/text-buffer.ts) | interface |  |
| [`BufferChangeSpan`](../src/core/buffer-change.ts) | interface |  |
| [`BufferLine`](../src/core/text-buffer.ts) | interface |  |
| [`BufferPosition`](../src/core/text-buffer.ts) | interface |  |
| [`BufferRetention`](../src/core/text-buffer.ts) | interface |  |
| [`Capabilities`](../src/core/workspace.ts) | interface | Edit origins allowed to change the document and permission to save its text. |
| [`CharacterWarning`](../src/core/character-warnings.ts) | interface |  |
| [`CharacterWarningBatch`](../src/core/character-warnings.ts) | interface |  |
| [`CharacterWarningConfiguration`](../src/core/character-warnings.ts) | interface |  |
| [`CharacterWarningKind`](../src/core/character-warnings.ts) | type |  |
| [`characterWarningLabel`](../src/core/character-warnings.ts) | function |  |
| [`CharacterWarningLimits`](../src/core/character-warnings.ts) | interface |  |
| [`CharacterWarningOptions`](../src/core/character-warnings.ts) | interface |  |
| [`ComparisonBaseline`](../src/core/comparison.ts) | interface |  |
| [`ComparisonCapture`](../src/core/comparison.ts) | interface |  |
| [`ComparisonController`](../src/core/comparison.ts) | interface |  |
| [`ComparisonHunk`](../src/core/comparison.ts) | interface | Exact hunk from one comparison run. |
| [`ComparisonReversion`](../src/core/comparison.ts) | interface |  |
| [`ComparisonSnapshot`](../src/core/comparison.ts) | interface |  |
| [`ComparisonTicket`](../src/core/comparison.ts) | interface |  |
| [`DiffHunk`](../src/core/diff.ts) | interface |  |
| [`DiffProgress`](../src/core/diff.ts) | interface |  |
| [`DiffRange`](../src/core/diff.ts) | interface |  |
| [`DiscoveredFold`](../src/core/fold-discovery.ts) | interface |  |
| [`discoverIndentationFolds`](../src/core/fold-discovery.ts) | function | Lazy off-side/marker discovery. |
| [`DocumentationContent`](../src/core/documentation.ts) | type |  |
| [`DocumentationPart`](../src/core/documentation.ts) | type | Provider/host content retains its format; literal text is never inferred to be Markdown. |
| [`DocumentChange`](../src/core/workspace.ts) | interface | The edits and position mapping between two revisions of one document. |
| [`DocumentEditRequest`](../src/core/workspace.ts) | type | Range edits or replacement text for a captured revision of one document. |
| [`DocumentFolding`](../src/core/folding.ts) | interface |  |
| [`DocumentId`](../src/core/workspace.ts) | type |  |
| [`DocumentLanguage`](../src/core/workspace.ts) | interface |  |
| [`DocumentSnapshot`](../src/core/workspace.ts) | interface | An immutable buffer and its local revision. |
| [`DocumentView`](../src/core/workspace.ts) | interface | A retained selection and fold state that can outlive the editor mounted on it. |
| [`DocumentViewMapping`](../src/core/selections.ts) | interface | Selections and viewport anchors follow the same text across a document change. |
| [`DocumentViewSnapshot`](../src/core/workspace.ts) | interface |  |
| [`EditingPair`](../src/core/language-configuration.ts) | interface |  |
| [`EditingRules`](../src/core/language-configuration.ts) | interface | Callbacks inspect this exact immutable buffer; language analysis and its cost belong to the host. |
| [`EditKind`](../src/core/history.ts) | type |  |
| [`EditOrigin`](../src/core/workspace.ts) | type |  |
| [`EditOutcome`](../src/core/workspace.ts) | type |  |
| [`EditReason`](../src/core/workspace.ts) | type |  |
| [`EditRequest`](../src/core/workspace.ts) | interface |  |
| [`EditResult`](../src/core/workspace.ts) | type | Success carries the resulting document revision. |
| [`EnterIndent`](../src/core/language-configuration.ts) | interface |  |
| [`FoldIndex`](../src/core/folding.ts) | type | One interval per outer collapsed fold; no array proportional to document line count. |
| [`FoldingSnapshot`](../src/core/folding.ts) | interface |  |
| [`FoldRange`](../src/core/folding.ts) | interface | Host-owned raw anchors include a visible header and at least one complete body row. |
| [`FoldRegion`](../src/core/folding.ts) | interface |  |
| [`FoldVersion`](../src/core/folding.ts) | interface |  |
| [`HistoryOptions`](../src/core/history.ts) | interface |  |
| [`HistoryRequest`](../src/core/workspace.ts) | interface |  |
| [`HistorySnapshot`](../src/core/history.ts) | interface |  |
| [`IndentationFoldingCursor`](../src/core/fold-discovery.ts) | type |  |
| [`IndentationFoldingOptions`](../src/core/fold-discovery.ts) | interface |  |
| [`IndentationFoldingProgress`](../src/core/fold-discovery.ts) | interface |  |
| [`KernelCursor`](../src/core/kernel-cursor.ts) | interface |  |
| [`KernelStatus`](../src/core/kernel-cursor.ts) | type |  |
| [`LanguageEditContext`](../src/core/language-configuration.ts) | interface |  |
| [`LoadedResource`](../src/core/workspace.ts) | interface |  |
| [`MappedPosition`](../src/core/positions.ts) | interface |  |
| [`Observable`](../src/core/observable.ts) | interface |  |
| [`ObservableListener`](../src/core/observable.ts) | type |  |
| [`Outcome`](../src/core/outcome.ts) | type | Result of a command or request against a captured workspace or view. |
| [`PairingContext`](../src/core/language-configuration.ts) | interface |  |
| [`PositionMapper`](../src/core/positions.ts) | type |  |
| [`PositionMapping`](../src/core/positions.ts) | interface |  |
| [`ResourceKey`](../src/core/workspace.ts) | interface | Persistent host key for a resource, scoped by project and variant. |
| [`ResourceLease`](../src/core/workspace.ts) | interface | Keeps a document in its workspace until the lease is disposed. |
| [`ResourceLoad`](../src/core/workspace.ts) | interface | Accept or reject the result of one load while it owns the resource. |
| [`ResourceMetadata`](../src/core/workspace.ts) | interface | Loading, permission, dirty and save state available without reading the document text. |
| [`ResourceSnapshot`](../src/core/workspace.ts) | type |  |
| [`ResourceVisibility`](../src/core/workspace.ts) | type |  |
| [`runSaveBatch`](../src/core/workspace.ts) | function | Write a group from captureSaves after earlier reservations on every participating document have settled. |
| [`SaveCapture`](../src/core/workspace.ts) | type |  |
| [`SaveReceipt`](../src/core/workspace.ts) | interface |  |
| [`SaveRefusal`](../src/core/workspace.ts) | type |  |
| [`SaveResponse`](../src/core/workspace.ts) | type |  |
| [`SaveResult`](../src/core/workspace.ts) | type |  |
| [`SaveReview`](../src/core/workspace.ts) | interface | Remote version and local revision explicitly reviewed before retrying a conflict. |
| [`SaveSettlement`](../src/core/workspace.ts) | type |  |
| [`SaveSubmission`](../src/core/workspace.ts) | interface | Captured text, revision and expected storage version supplied to a host write. |
| [`SaveTicket`](../src/core/workspace.ts) | interface | One captured write. |
| [`SaveWriter`](../src/core/workspace.ts) | type |  |
| [`Selection`](../src/core/selections.ts) | interface |  |
| [`SelectionSet`](../src/core/selections.ts) | interface |  |
| [`TextBuffer`](../src/core/text-buffer.ts) | class | Immutable persistent piece tree. |
| [`textDifference`](../src/core/changes.ts) | function | Minimal single replacement for explicit whole-text boundaries such as native input or canonical saves. |
| [`TextEdit`](../src/core/changes.ts) | interface | Offsets are UTF-16 code units in the original document. |
| [`TextResourceHandle`](../src/core/workspace.ts) | interface | Observe one resource from its creation through release, including periods when its text is unavailable. |
| [`TextResourceOptions`](../src/core/workspace.ts) | type | Omit text to open a loading document. |
| [`TextTransaction`](../src/core/text-transaction.ts) | interface |  |
| [`TextTransactionOptions`](../src/core/workspace.ts) | interface |  |
| [`TextWriteResult`](../src/core/workspace.ts) | type | Success carries the current revision and whether the text changed. |
| [`ViewId`](../src/core/workspace.ts) | type |  |
| [`Workspace`](../src/core/workspace.ts) | class | Framework-free resource ownership and versioned transactions. |
| [`WorkspaceOptions`](../src/core/workspace.ts) | interface | History limits and the handler for errors thrown by observable listeners. |
| [`WorkspaceSnapshot`](../src/core/workspace.ts) | interface |  |

## `sttropez/browser`

Declarations start at `browser/index.d.ts` in the assets directory.

| Export | Kind | Purpose |
| --- | --- | --- |
| [`attachEditorLanguage`](../src/browser/editor-language.ts) | function | Independently mounted panels on the same editor and provider share its source binding. |
| [`attachFolding`](../src/browser/folding-controller.ts) | function | One discovery policy for one retained view. |
| [`BracketHighlights`](../src/browser/bracket-highlights.ts) | interface |  |
| [`BracketHighlightSnapshot`](../src/browser/bracket-highlights.ts) | interface |  |
| [`BrowserLspWorkspace`](../src/browser/lsp-workspace.ts) | class | Shares the protocol workspace's bindings and scopes. |
| [`BrowserLspWorkspaceOptions`](../src/browser/lsp-workspace.ts) | interface |  |
| [`BuiltinCommandId`](../src/browser/command-registry.ts) | type |  |
| [`CapturedInsertion`](../src/browser/captured-insertion.ts) | interface |  |
| [`CapturedViewOptions`](../src/browser/captured-view.ts) | interface |  |
| [`CapturedViewRequest`](../src/browser/captured-view.ts) | interface |  |
| [`captureViewRequest`](../src/browser/captured-view.ts) | function | Capture a request until the editor closes or its source changes. |
| [`CaretRectangle`](../src/browser/text-geometry.ts) | interface |  |
| [`ChangedDocument`](../src/browser/language-command.ts) | interface |  |
| [`CharacterWarningCapture`](../src/browser/character-warnings.ts) | interface |  |
| [`CharacterWarningHighlights`](../src/browser/character-warnings.ts) | interface |  |
| [`CodeActionChoice`](../src/browser/code-action-controller.ts) | interface |  |
| [`CodeActionController`](../src/browser/code-action-controller.ts) | interface |  |
| [`CodeActionControllerOptions`](../src/browser/code-action-controller.ts) | interface |  |
| [`CodeActionPopupOptions`](../src/browser/code-action-popup.ts) | interface |  |
| [`CodeActionPreview`](../src/browser/code-action-controller.ts) | interface |  |
| [`CodeActionRefusal`](../src/browser/code-action-controller.ts) | type |  |
| [`CodeActionSnapshot`](../src/browser/code-action-controller.ts) | interface |  |
| [`ColorPresentationChoice`](../src/browser/document-color-controller.ts) | interface |  |
| [`ColorPresentationReview`](../src/browser/document-color-controller.ts) | interface |  |
| [`CommandEditReviewer`](../src/browser/language-command.ts) | type |  |
| [`CommandId`](../src/browser/command-registry.ts) | type |  |
| [`ComparisonAlignmentSnapshot`](../src/browser/comparison-alignment.ts) | interface |  |
| [`ComparisonViewState`](../src/browser/comparison.ts) | interface | Both pane views and layout for one working resource. |
| [`CompletionChoice`](../src/browser/completion-controller.ts) | interface |  |
| [`CompletionController`](../src/browser/completion-controller.ts) | interface |  |
| [`CompletionControllerOptions`](../src/browser/completion-controller.ts) | interface |  |
| [`CompletionSnapshot`](../src/browser/completion-controller.ts) | interface |  |
| [`CompletionSnippet`](../src/browser/completion-controller.ts) | interface |  |
| [`ControlStrings`](../src/browser/control-strings.ts) | interface |  |
| [`createNavigationHistory`](../src/browser/navigation-history.ts) | function | Keep successful jumps and map the saved positions through document changes. |
| [`DecorationLayer`](../src/browser/decoration-layers.ts) | interface |  |
| [`DecorationLayerOptions`](../src/browser/decoration-layers.ts) | interface |  |
| [`DecorationLayers`](../src/browser/decoration-layers.ts) | interface |  |
| [`DecorationProvider`](../src/browser/decoration-layers.ts) | interface |  |
| [`DiagnosticController`](../src/browser/diagnostic-controller.ts) | interface |  |
| [`DiagnosticControllerOptions`](../src/browser/diagnostic-controller.ts) | interface |  |
| [`diagnosticDecoration`](../src/browser/diagnostic-controller.ts) | function | The same marks serve provider pushes and host-supplied diagnostics. |
| [`DiagnosticSnapshot`](../src/browser/diagnostic-controller.ts) | interface |  |
| [`DocumentationContent`](../src/core/documentation.ts) | type |  |
| [`DocumentationOptions`](../src/browser/documentation.ts) | interface |  |
| [`DocumentationPart`](../src/core/documentation.ts) | type | Provider/host content retains its format; literal text is never inferred to be Markdown. |
| [`DocumentColorChoice`](../src/browser/document-color-controller.ts) | interface |  |
| [`DocumentColorController`](../src/browser/document-color-controller.ts) | interface |  |
| [`DocumentColorControllerOptions`](../src/browser/document-color-controller.ts) | interface |  |
| [`DocumentColorSnapshot`](../src/browser/document-color-controller.ts) | interface |  |
| [`DocumentLinkChoice`](../src/browser/document-link-controller.ts) | interface |  |
| [`DocumentLinkController`](../src/browser/document-link-controller.ts) | interface |  |
| [`DocumentLinkControllerOptions`](../src/browser/document-link-controller.ts) | interface |  |
| [`DocumentLinkSnapshot`](../src/browser/document-link-controller.ts) | interface |  |
| [`EditorCommand`](../src/browser/command-registry.ts) | interface |  |
| [`EditorCommandInfo`](../src/browser/command-registry.ts) | interface |  |
| [`EditorCommands`](../src/browser/command-registry.ts) | interface | Register, inspect and run commands on a specific editor mount. |
| [`EditorDiagnostic`](../src/browser/diagnostic-controller.ts) | interface |  |
| [`EditorEditIntent`](../src/browser/text-editor.ts) | type |  |
| [`EditorKeymap`](../src/browser/command-registry.ts) | interface | Bind shortcuts for this mount and forward a shared shortcut from a host control. |
| [`EditorLanguageAttachment`](../src/browser/editor-language.ts) | type | Enabled controllers share the attachment lifetime. |
| [`EditorLanguageControllers`](../src/browser/editor-language.ts) | interface |  |
| [`EditorLanguageOptions`](../src/browser/editor-language.ts) | interface | Features and their controls are enabled unless the host disables them. |
| [`EditorPasteHandler`](../src/browser/text-editor.ts) | type | Read custom formats during the paste event and return a converter for the captured insertion. |
| [`EditorRevealOptions`](../src/browser/text-editor.ts) | interface | Set scrolling, selection and focus behavior for a destination. |
| [`EditorRevealTarget`](../src/browser/text-editor.ts) | type |  |
| [`EditorSettings`](../src/browser/text-editor.ts) | interface |  |
| [`EditRefusedDetail`](../src/browser/input-events.ts) | interface |  |
| [`editRefusedEvent`](../src/browser/input-events.ts) | value | Bubbles from the editor root when read-only authority prevents an input gesture. |
| [`FindBar`](../src/browser/find-bar.ts) | interface |  |
| [`FindBarOptions`](../src/browser/find-bar.ts) | interface |  |
| [`FindDiagnostics`](../src/browser/find.ts) | interface | Maximum search step and last replacement transaction durations, in milliseconds. |
| [`FindReason`](../src/browser/find.ts) | type | Stable cause of the last published notice, independent of its display message. |
| [`FindSnapshot`](../src/browser/find.ts) | interface | Current query, revision, match count and replacement notice. |
| [`FoldDiscovery`](../src/browser/folding-controller.ts) | type |  |
| [`FoldDiscoveryBatch`](../src/browser/folding-controller.ts) | interface |  |
| [`FoldDiscoveryCursor`](../src/browser/folding-controller.ts) | type |  |
| [`FoldDiscoveryResult`](../src/browser/folding-controller.ts) | type |  |
| [`FoldingController`](../src/browser/folding-controller.ts) | interface |  |
| [`FoldingStatus`](../src/browser/folding-controller.ts) | interface |  |
| [`FoldLabels`](../src/browser/viewport.ts) | interface |  |
| [`HoverController`](../src/browser/hover-controller.ts) | interface |  |
| [`HoverControllerOptions`](../src/browser/hover-controller.ts) | interface |  |
| [`HoverDiagnostics`](../src/browser/hover-controller.ts) | type | Hosts with project-wide analysis can supply the diagnostics they actually paint. |
| [`HoverPopupAction`](../src/browser/hover-popup.ts) | interface |  |
| [`HoverPopupOptions`](../src/browser/hover-popup.ts) | interface |  |
| [`HoverSnapshot`](../src/browser/hover-controller.ts) | interface |  |
| [`InlineDecoration`](../src/browser/viewport.ts) | interface |  |
| [`InputConflictDetail`](../src/browser/input-events.ts) | interface | A recovery notification, not permission to apply an edit. |
| [`inputConflictEvent`](../src/browser/input-events.ts) | value | Dispatched on the editor's input. |
| [`isEditorIdle`](../src/browser/captured-view.ts) | function | A mounted, enabled editor with no composition, insertion or replacement in progress. |
| [`KeyBindingOptions`](../src/browser/command-registry.ts) | interface |  |
| [`LanguageConfiguration`](../src/browser/text-editor.ts) | interface | Editing rules, line coloring and fold discovery for a language. |
| [`LanguageRefusal`](../src/browser/editor-language.ts) | type |  |
| [`LineClass`](../src/browser/viewport.ts) | type |  |
| [`LineDecorator`](../src/browser/viewport.ts) | type | Return decorations for one requested fragment using absolute document offsets. |
| [`LinePrompt`](../src/browser/text-editor.ts) | type | Ask the host for a one-based line number and cancel the prompt if its target expires. |
| [`LineTokenizer`](../src/browser/line-tokenizer.ts) | interface | A synchronous line lexer with document offsets and immutable state. |
| [`LineTokens`](../src/browser/line-tokenizer.ts) | interface |  |
| [`LocatedRange`](../src/browser/text-editor.ts) | interface |  |
| [`LspHighlightSnapshot`](../src/browser/lsp-highlights.ts) | interface |  |
| [`LspWorkspace`](../src/protocol/lsp-workspace.ts) | type | One explicitly owned provider connection and synchronization stream per workspace/configuration. |
| [`mountFindBar`](../src/browser/find-bar.ts) | function | Mount outside the editor subtree. |
| [`mountTextComparison`](../src/browser/comparison.ts) | function | Two independently virtualized panes. |
| [`mountTextEditor`](../src/browser/text-editor.ts) | function | Text editor with bounded native input and virtualized rendering. |
| [`NavigationChoice`](../src/browser/navigation-controller.ts) | interface |  |
| [`NavigationController`](../src/browser/navigation-controller.ts) | interface |  |
| [`NavigationControllerOptions`](../src/browser/navigation-controller.ts) | interface |  |
| [`NavigationControlOptions`](../src/browser/location-chooser.ts) | interface |  |
| [`NavigationDepths`](../src/browser/navigation-history.ts) | interface |  |
| [`NavigationDestination`](../src/browser/navigation-controller.ts) | interface |  |
| [`NavigationHistory`](../src/browser/navigation-history.ts) | interface |  |
| [`NavigationKind`](../src/browser/navigation-controller.ts) | type |  |
| [`NavigationOrigin`](../src/browser/navigation-history.ts) | interface |  |
| [`NavigationPointerLink`](../src/browser/navigation-controller.ts) | interface |  |
| [`NavigationPresentation`](../src/browser/navigation-controller.ts) | type | A mounted destination, a jump presented by the host, or an unavailable pane. |
| [`NavigationRequest`](../src/browser/navigation-controller.ts) | interface |  |
| [`NavigationResult`](../src/browser/navigation-controller.ts) | interface |  |
| [`NavigationSnapshot`](../src/browser/navigation-controller.ts) | interface |  |
| [`NavigationTravel`](../src/browser/navigation-history.ts) | type |  |
| [`OccurrencesController`](../src/browser/lsp-highlights.ts) | interface |  |
| [`openWebSocketTransport`](../src/browser/lsp-websocket.ts) | function | Host-owned, text-message JSON-RPC framing. |
| [`Outcome`](../src/core/outcome.ts) | type | Result of a command or request against a captured workspace or view. |
| [`OverlayPosition`](../src/browser/anchored-overlay.ts) | interface |  |
| [`PrepareLanguageRequest`](../src/protocol/lsp-client.ts) | type |  |
| [`PresentedLine`](../src/browser/viewport.ts) | interface | The visible UTF-16 fragment of a source line, identified by document and revision. |
| [`RenameController`](../src/browser/rename-controller.ts) | interface |  |
| [`RenameControllerOptions`](../src/browser/rename-controller.ts) | interface |  |
| [`RenamePopupOptions`](../src/browser/rename-popup.ts) | interface |  |
| [`RenamePreview`](../src/browser/rename-controller.ts) | interface |  |
| [`RenameSnapshot`](../src/browser/rename-controller.ts) | interface |  |
| [`RenderedRowBounds`](../src/browser/viewport.ts) | interface |  |
| [`ResolvedControlStrings`](../src/browser/control-strings.ts) | interface |  |
| [`ResolvedEditorLanguage`](../src/browser/text-editor.ts) | interface |  |
| [`ResolvedEditorSettings`](../src/browser/text-editor.ts) | interface |  |
| [`RevealAlignment`](../src/browser/viewport.ts) | type |  |
| [`RevealOptions`](../src/browser/viewport.ts) | interface |  |
| [`ServerCommands`](../src/browser/language-command.ts) | interface |  |
| [`SignatureController`](../src/browser/signature-controller.ts) | interface |  |
| [`SignatureControllerOptions`](../src/browser/signature-controller.ts) | interface |  |
| [`SignaturePopupOptions`](../src/browser/signature-popup.ts) | interface |  |
| [`SignatureSnapshot`](../src/browser/signature-controller.ts) | interface |  |
| [`TextComparison`](../src/browser/comparison.ts) | interface | Two review panes with hunk navigation and guarded reversion against the captured baseline. |
| [`TextComparisonDiagnostics`](../src/browser/comparison.ts) | interface | Diff step durations and the current scroll and row-alignment state. |
| [`TextComparisonHunk`](../src/browser/comparison.ts) | interface |  |
| [`TextComparisonOptions`](../src/browser/comparison.ts) | interface | Set pane settings, scroll linking and optional review controls. |
| [`TextComparisonSnapshot`](../src/browser/comparison.ts) | interface |  |
| [`TextEditor`](../src/browser/text-editor.ts) | interface | One mounted editor with its own input, viewport, commands and lifetime signal. |
| [`TextEditorActivity`](../src/browser/text-editor.ts) | interface |  |
| [`TextEditorDiagnostics`](../src/browser/text-editor.ts) | interface | Input-handler measurements and activity captured when diagnostics are read. |
| [`TextEditorEdit`](../src/browser/text-editor.ts) | interface |  |
| [`TextEditorEditTransform`](../src/browser/text-editor.ts) | type |  |
| [`TextEditorOptions`](../src/browser/text-editor.ts) | interface | Choose initial settings, read-only mode and Go to Line prompt at mount. |
| [`TextEditorSnapshot`](../src/browser/text-editor.ts) | interface | The mount’s focus, composition and edit availability. |
| [`TextViewport`](../src/browser/viewport.ts) | interface | The mounted document surface for scrolling, decoration layers and text geometry. |
| [`TokenizerState`](../src/browser/line-tokenizer.ts) | type |  |
| [`ViewportActivity`](../src/browser/viewport.ts) | interface |  |
| [`ViewportDiagnostics`](../src/browser/viewport.ts) | interface |  |
| [`ViewportSettings`](../src/browser/viewport.ts) | interface | Presentation choices shared by source and comparison panes. |
| [`ViewportSnapshot`](../src/browser/viewport.ts) | interface |  |
| [`ViewRestoreOptions`](../src/browser/view-state.ts) | interface |  |
| [`ViewRestoreResult`](../src/browser/view-state.ts) | interface |  |
| [`ViewState`](../src/browser/view-state.ts) | interface |  |
| [`WebSocketTransportOptions`](../src/browser/lsp-websocket.ts) | interface |  |

## `sttropez/protocol`

Declarations start at `protocol/index.d.ts` in the assets directory.

| Export | Kind | Purpose |
| --- | --- | --- |
| [`CancelSignal`](../src/protocol/lsp-scope-requests.ts) | interface | Minimal abort-event contract shared by browser and headless hosts. |
| [`createLspFoldingClient`](../src/protocol/lsp-folding.ts) | function |  |
| [`createRpcTransportPair`](../src/protocol/json-rpc.ts) | function | In-memory client and server endpoints for scripting a provider with a host-controlled delivery queue. |
| [`DocumentationContent`](../src/core/documentation.ts) | type |  |
| [`DocumentationPart`](../src/core/documentation.ts) | type | Provider/host content retains its format; literal text is never inferred to be Markdown. |
| [`isStaleRequest`](../src/protocol/wire.ts) | function |  |
| [`JsonValue`](../src/protocol/wire.ts) | type |  |
| [`LspApplyEdit`](../src/protocol/lsp-features.ts) | interface |  |
| [`LspApplyEditResult`](../src/protocol/lsp-features.ts) | interface |  |
| [`LspBindingCapture`](../src/protocol/lsp-workspace.ts) | interface |  |
| [`LspCall`](../src/protocol/lsp-session.ts) | interface |  |
| [`LspChangeHint`](../src/protocol/lsp-positions.ts) | interface |  |
| [`LspClientDiagnostics`](../src/protocol/lsp-client.ts) | interface |  |
| [`LspClientFeature`](../src/protocol/lsp-session.ts) | type |  |
| [`LspColor`](../src/protocol/lsp-features.ts) | type |  |
| [`LspCommand`](../src/protocol/lsp-command-value.ts) | interface |  |
| [`LspCommandAuthorization`](../src/protocol/lsp-session.ts) | interface | Host grant for one invocation, including opaque arguments; never inferred from a server response. |
| [`LspCommandCall`](../src/protocol/lsp-session.ts) | interface |  |
| [`LspCommandPolicy`](../src/protocol/lsp-command.ts) | type | Called once for each captured invocation. |
| [`LspCommandRoute`](../src/protocol/lsp-command.ts) | type |  |
| [`LspConnectContext`](../src/protocol/lsp-session.ts) | interface |  |
| [`LspCooperate`](../src/protocol/lsp-positions.ts) | type |  |
| [`LspDiagnostic`](../src/protocol/lsp-features.ts) | interface |  |
| [`LspDiagnostics`](../src/protocol/lsp-features.ts) | interface |  |
| [`LspDiagnosticState`](../src/protocol/lsp-workspace.ts) | interface |  |
| [`LspDocument`](../src/protocol/lsp-session.ts) | interface |  |
| [`LspDocumentCapture`](../src/protocol/lsp-session.ts) | interface |  |
| [`LspDocumentColor`](../src/protocol/lsp-features.ts) | interface |  |
| [`LspDocumentEdits`](../src/protocol/lsp-features.ts) | interface |  |
| [`LspDocumentFeature`](../src/protocol/lsp-session.ts) | type |  |
| [`LspDocumentHighlight`](../src/protocol/lsp-highlights.ts) | interface |  |
| [`LspDocumentRequest`](../src/protocol/lsp-client.ts) | interface |  |
| [`LspDocumentSnapshot`](../src/protocol/lsp-session.ts) | interface |  |
| [`LspEditNotes`](../src/protocol/lsp-workspace-edit.ts) | interface |  |
| [`LspEditTarget`](../src/protocol/lsp-features.ts) | interface |  |
| [`LspFeature`](../src/protocol/lsp-session.ts) | type |  |
| [`LspFeatureClient`](../src/protocol/lsp-client.ts) | interface |  |
| [`LspFoldingClient`](../src/protocol/lsp-folding.ts) | type |  |
| [`LspHostCommandContext`](../src/protocol/lsp-command.ts) | interface |  |
| [`LspLineIndex`](../src/protocol/lsp-positions.ts) | class | Reuses the buffer's LF index and retains only additional bare-CR positions. |
| [`LspLocation`](../src/protocol/lsp-features.ts) | interface |  |
| [`LspLocationTarget`](../src/protocol/lsp-features.ts) | type |  |
| [`LspPosition`](../src/protocol/lsp-positions.ts) | type |  |
| [`LspPrepare`](../src/protocol/lsp-workspace.ts) | type | Optional host custom-message preparation, inside the feature's captured request lifetime. |
| [`LspRange`](../src/protocol/lsp-positions.ts) | type |  |
| [`lspRangeOffsets`](../src/protocol/lsp-features.ts) | function | LSP clamps characters to the line end; nonexistent lines and reversed wire ranges remain invalid. |
| [`LspRegistration`](../src/protocol/lsp-session.ts) | interface |  |
| [`LspRequestContext`](../src/protocol/lsp-session.ts) | interface |  |
| [`LspRequestHandler`](../src/protocol/lsp-session.ts) | type |  |
| [`LspResolvedTarget`](../src/protocol/lsp-targets.ts) | interface |  |
| [`LspScopeAccess`](../src/protocol/lsp-workspace.ts) | interface |  |
| [`LspSelectorDocument`](../src/protocol/lsp-selector.ts) | interface | Text-document selectors only; notebook and file-watcher registration are not advertised. |
| [`LspSessionMetrics`](../src/protocol/lsp-session.ts) | interface |  |
| [`LspSessionOptions`](../src/protocol/lsp-session.ts) | interface | Provide the connection factory, scheduler and configuration for a protocol session. |
| [`LspSessionSnapshot`](../src/protocol/lsp-session.ts) | interface |  |
| [`LspSignature`](../src/protocol/lsp-features.ts) | interface |  |
| [`LspTargetContext`](../src/protocol/lsp-targets.ts) | interface |  |
| [`LspTargetResolver`](../src/protocol/lsp-targets.ts) | type |  |
| [`LspTargetSource`](../src/protocol/lsp-targets.ts) | type | A project document, or read-only contents without a project resource. |
| [`LspTextChange`](../src/protocol/lsp-positions.ts) | interface |  |
| [`LspWorkspace`](../src/protocol/lsp-workspace.ts) | class | One explicitly owned provider connection and synchronization stream per workspace/configuration. |
| [`LspWorkspaceEdit`](../src/protocol/lsp-features.ts) | interface |  |
| [`LspWorkspaceEditNote`](../src/protocol/lsp-workspace-edit.ts) | interface |  |
| [`LspWorkspaceMetrics`](../src/protocol/lsp-workspace.ts) | interface | Preparation can synchronize the capture and send custom requests on its behalf. |
| [`LspWorkspaceOptions`](../src/protocol/lsp-workspace.ts) | interface | Configure the shared session, diagnostic delivery and host resolution of unopened targets. |
| [`LspWorkspaceScope`](../src/protocol/lsp-workspace.ts) | interface | Own document bindings, requests and subscriptions that share a workspace connection. |
| [`LspWorkspaceSnapshot`](../src/protocol/lsp-workspace.ts) | interface |  |
| [`Outcome`](../src/core/outcome.ts) | type | Result of a command or request against a captured workspace or view. |
| [`ProtocolDecodeError`](../src/protocol/wire.ts) | class | Malformed or unsupported provider data; distinct from host validation and callbacks. |
| [`RpcCall`](../src/protocol/json-rpc.ts) | interface |  |
| [`RpcError`](../src/protocol/wire.ts) | class |  |
| [`RpcId`](../src/protocol/json-rpc.ts) | type |  |
| [`RpcMetrics`](../src/protocol/json-rpc.ts) | interface |  |
| [`RpcOptions`](../src/protocol/json-rpc.ts) | interface |  |
| [`RpcRequestContext`](../src/protocol/json-rpc.ts) | interface |  |
| [`RpcScheduler`](../src/protocol/json-rpc.ts) | type | Hosts supply scheduling; this module imports no platform, networking or storage APIs. |
| [`RpcTransport`](../src/protocol/json-rpc.ts) | interface |  |

## `sttropez/kernels`

Declarations start at `kernels/index.d.ts` in the assets directory.

| Export | Kind | Purpose |
| --- | --- | --- |
| [`bufferDifference`](../src/core/buffer-change.ts) | function | Return a replacement span after skipping storage shared by the two versions. |
| [`composePositionMaps`](../src/core/positions.ts) | function | Known maps compile sequential semantics; opaque host mappings retain their own ordered pipeline. |
| [`decodeLspDiagnostics`](../src/protocol/lsp-features.ts) | function | Place valid wire ranges against this explicit snapshot without inventing a provider version. |
| [`JsonRpcConnection`](../src/protocol/json-rpc.ts) | class | Bidirectional JSON-RPC 2.0 over an ordered, message-delimited host transport. |
| [`LspSession`](../src/protocol/lsp-session.ts) | type | Host-driven LSP 3.17 session. |
| [`Outcome`](../src/core/outcome.ts) | type | Result of a command or request against a captured workspace or view. |
