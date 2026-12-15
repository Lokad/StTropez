export type { PrepareLanguageRequest } from "../protocol/lsp-client.ts";
export type { LspWorkspace } from "../protocol/lsp-workspace.ts";
export type { LineTokens, LineTokenizer, TokenizerState } from "./line-tokenizer.ts";

export type {
    BuiltinCommandId,
    EditorCommand,
    EditorCommandInfo,
    KeyBindingOptions,
    EditorCommands,
    EditorKeymap
} from "./command-registry.ts";
export type { ViewRestoreOptions, ViewRestoreResult, ViewState } from "./view-state.ts";
export { editRefusedEvent, inputConflictEvent } from "./input-events.ts";
export type { EditRefusedDetail, InputConflictDetail } from "./input-events.ts";
export type {
    DecorationLayer,
    DecorationLayerOptions,
    DecorationLayers,
    DecorationProvider
} from "./decoration-layers.ts";
export type {
    InlineDecoration,
    LineClass,
    LineDecorator,
    PresentedLine,
    RenderedRowBounds,
    RevealAlignment,
    RevealOptions,
    TextViewport,
    ViewportSettings,
    ViewportActivity,
    ViewportMetrics,
    ViewportSnapshot
} from "./viewport.ts";
export { mountTextEditor } from "./text-editor.ts";
export type { OverlayPosition } from "./anchored-overlay.ts";
export type { BracketHighlights, BracketHighlightSnapshot } from "./bracket-highlights.ts";
export type { CharacterWarningHighlights, CharacterWarningCapture } from "./character-warnings.ts";
export type {
    FoldDiscovery,
    FoldDiscoveryBatch,
    FoldDiscoveryResult,
    FoldDiscoveryCursor,
    FoldingStatus,
    FoldingController
} from "./folding-controller.ts";
export { openWebSocketTransport } from "./lsp-websocket.ts";
export { BrowserLspWorkspace, type BrowserLspWorkspaceOptions } from "./lsp-workspace.ts";
export type { WebSocketTransportOptions } from "./lsp-websocket.ts";
export { diagnosticDecoration } from "./diagnostic-controller.ts";
export { createNavigationHistory, type NavigationHistory, type NavigationOrigin } from "./navigation-history.ts";
export type { Outcome } from "../core/outcome.ts";
export type {
    DocumentColorChoice,
    ColorPresentationChoice,
    ColorPresentationReview,
    DocumentColorSnapshot,
    DocumentColorController,
    DocumentColorControllerOptions
} from "./document-color-controller.ts";
export type {
    DocumentLinkChoice,
    DocumentLinkController,
    DocumentLinkControllerOptions,
    DocumentLinkSnapshot
} from "./document-link-controller.ts";
export type { RenamePopupOptions } from "./rename-popup.ts";
export type { RenameController, RenameControllerOptions, RenamePreview, RenameSnapshot } from "./rename-controller.ts";
export type { SignatureController, SignatureControllerOptions, SignatureSnapshot } from "./signature-controller.ts";
export type { HoverPopupOptions } from "./hover-popup.ts";
export type {
    NavigationRequest,
    NavigationKind,
    NavigationController,
    NavigationControllerOptions,
    NavigationPointerLink,
    NavigationSnapshot,
    NavigationResult,
    NavigationChoice,
    NavigationDestination,
    NavigationPresentation
} from "./navigation-controller.ts";
export type { HoverController, HoverControllerOptions, HoverDiagnostics, HoverSnapshot } from "./hover-controller.ts";
export type { CodeActionPopupOptions } from "./code-action-popup.ts";
export type {
    CodeActionController,
    CodeActionControllerOptions,
    CodeActionSnapshot,
    CodeActionChoice,
    CodeActionPreview
} from "./code-action-controller.ts";
export type {
    DiagnosticController,
    DiagnosticControllerOptions,
    DiagnosticSnapshot,
    EditorDiagnostic
} from "./diagnostic-controller.ts";
export type { ChangedDocument, ServerCommands } from "./language-command.ts";
export { attachEditorLanguage, type EditorLanguageOptions, type EditorLanguageAttachment } from "./editor-language.ts";
export type { DocumentationOptions } from "./documentation.ts";
export type { DocumentationContent, DocumentationPart } from "../core/documentation.ts";
export type { LspHighlightSnapshot, OccurrencesController } from "./lsp-highlights.ts";
export type {
    CompletionController,
    CompletionControllerOptions,
    CompletionSnapshot,
    CompletionSnippet,
    CompletionChoice
} from "./completion-controller.ts";
export type {
    EditorEditIntent,
    EditorPasteHandler,
    EditorRevealOptions,
    EditorRevealTarget,
    LocatedRange,
    LanguageConfiguration,
    EditorSettings,
    ResolvedEditorSettings,
    LinePrompt,
    TextEditor,
    TextEditorSnapshot,
    TextEditorMetrics,
    TextEditorActivity,
    TextEditorEdit,
    TextEditorEditTransform,
    TextEditorOptions
} from "./text-editor.ts";
export type { CapturedInsertion } from "./captured-insertion.ts";
export { captureViewRequest, isEditorIdle } from "./captured-view.ts";
export type { CapturedViewRequest, CapturedViewOptions } from "./captured-view.ts";

export {
    attachIconPicker,
    type IconPicker,
    type IconChoice,
    type IconPart,
    type IconProvider,
    type IconTarget
} from "./icon-picker.ts";
export { mountFindBar, type FindBarOptions, type FindBar } from "./find-bar.ts";
export type { FindSnapshot, FindMetrics, FindReason } from "./find.ts";

export { mountTextComparison } from "./comparison.ts";
export type {
    ComparisonViewState,
    TextComparison,
    TextComparisonOptions,
    TextComparisonSnapshot,
    TextComparisonMetrics
} from "./comparison.ts";
export type { ComparisonAlignmentSnapshot } from "./comparison-alignment.ts";
export type { CodeActionRefusal } from "./code-action-controller.ts";
export type { CaretRectangle } from "./text-geometry.ts";
export type { CommandEditReviewer } from "./language-command.ts";
export type { CommandId } from "./command-registry.ts";
export type { NavigationDepths, NavigationTravel } from "./navigation-history.ts";
export type { ResolvedEditorLanguage } from "./text-editor.ts";
export type { EditorLanguageControllers, LanguageRefusal } from "./editor-language.ts";
