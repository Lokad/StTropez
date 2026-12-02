export type { LspRequestHandler } from "./lsp-session.ts";
export type { Outcome } from "../core/outcome.ts";
export type { LspFeatureClient, LspDocumentRequest } from "./lsp-client.ts";
export { RpcError, ProtocolDecodeError } from "./wire.ts";
export type { JsonValue } from "./wire.ts";
export { JsonRpcConnection, createRpcTransportPair } from "./json-rpc.ts";
export type { RpcId, RpcTransport, RpcScheduler, RpcOptions, RpcCall, RpcRequestContext } from "./json-rpc.ts";
export { LspLineIndex } from "./lsp-positions.ts";
export type { LspPosition, LspRange, LspTextChange, LspCooperate, LspChangeHint } from "./lsp-positions.ts";
export type {
    LspFeature,
    LspClientFeature,
    LspDocumentFeature,
    LspCommandAuthorization,
    LspCommandCall,
    LspDocumentSnapshot,
    LspDocument,
    LspDocumentCapture,
    LspCall,
    LspConnectContext,
    LspRequestContext,
    LspRegistration,
    LspSessionSnapshot,
    LspSessionOptions
} from "./lsp-session.ts";
export { decodeLspDiagnostics, lspRangeOffsets } from "./lsp-features.ts";
export type {
    LspDiagnostic,
    LspDiagnostics,
    LspLocationTarget,
    LspLocation,
    LspEditTarget,
    LspDocumentEdits,
    LspWorkspaceEdit,
    LspApplyEdit,
    LspApplyEditResult
} from "./lsp-features.ts";
export type { LspCommand } from "./lsp-command-value.ts";
export { LspWorkspace } from "./lsp-workspace.ts";
export type {
    LspWorkspaceOptions,
    LspWorkspaceScope,
    LspScopeAccess,
    LspPrepare,
    LspBindingCapture,
    LspDiagnosticState,
    LspWorkspaceSnapshot
} from "./lsp-workspace.ts";
export type { CancelSignal } from "./lsp-scope-requests.ts";
export type { LspTargetContext, LspTargetSource, LspTargetResolver } from "./lsp-targets.ts";
export type { LspWorkspaceEditNote, LspEditNotes } from "./lsp-workspace-edit.ts";
export type { LspCommandPolicy, LspCommandRoute, LspHostCommandContext } from "./lsp-command.ts";
export { createLspFoldingClient, type LspFoldingClient } from "./lsp-folding.ts";
export type { DocumentationContent, DocumentationPart } from "../core/documentation.ts";
export type { LspDocumentHighlight } from "./lsp-highlights.ts";

export type { LspSignature, LspColor, LspDocumentColor } from "./lsp-features.ts";
export type { LspSelectorDocument } from "./lsp-selector.ts";
export type { LspResolvedTarget } from "./lsp-targets.ts";
