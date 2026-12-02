export type { EditRefusal } from "./core/workspace.ts";
export type { Outcome } from "./core/outcome.ts";
export { textDifference } from "./core/changes.ts";
export type { TextEdit } from "./core/changes.ts";
export { anchoredRange, composePositionMaps } from "./core/positions.ts";
export type { Affinity, AnchoredRange, MappedPosition, PositionMapper, PositionMapping } from "./core/positions.ts";
export { TextBuffer } from "./core/text-buffer.ts";
export type { BufferChange, BufferLine, BufferPosition, BufferRetention } from "./core/text-buffer.ts";

export type { FoldIndex } from "./core/folding.ts";
export type { FoldRange, FoldRegion, FoldVersion, FoldingSnapshot, DocumentFolding } from "./core/folding.ts";
export type {
    DiscoveredFold,
    IndentationFoldingOptions,
    IndentationFoldingProgress,
    IndentationFoldingCursor
} from "./core/fold-discovery.ts";
export type { DiffHunk, DiffProgress, DiffRange } from "./core/diff.ts";
export type {
    ComparisonBaseline,
    ComparisonController,
    ComparisonHunk,
    ComparisonSnapshot
} from "./core/comparison.ts";
export type { EditKind, HistorySnapshot, Selection } from "./core/history.ts";
export type { SelectionSet } from "./core/selections.ts";
export type {
    EditingRules,
    EditingPair,
    LanguageEditContext,
    PairingContext,
    EnterIndent
} from "./core/language-edits.ts";
export type { BracketMatchOptions, BracketMatchResult } from "./core/bracket-matching.ts";
export { characterWarningLabel } from "./core/character-warnings.ts";
export type {
    CharacterWarningKind,
    CharacterWarningOptions,
    CharacterWarningConfiguration,
    CharacterWarning,
    CharacterWarningLimits,
    CharacterWarningBatch
} from "./core/character-warnings.ts";
export { runSaveBatch, Workspace, type SaveResponse } from "./core/workspace.ts";
export type { TextTransaction } from "./core/text-transaction.ts";
export type {
    BatchEditResult,
    Capabilities,
    DocumentChange,
    DocumentEditRequest,
    DocumentId,
    DocumentLanguage,
    DocumentSnapshot,
    DocumentView,
    DocumentViewSnapshot,
    EditOrigin,
    EditRequest,
    EditResult,
    HistoryRequest,
    ResourceKey,
    ResourceLease,
    ResourceMetadata,
    ResourceVisibility,
    SaveReceipt,
    SaveReview,
    SaveSubmission,
    SaveTicket,
    TextResourceHandle,
    TextResourceOptions,
    TextTransactionOptions,
    TextWriteResult,
    ViewId,
    WorkspaceOptions,
    WorkspaceSnapshot
} from "./core/workspace.ts";
export type { AfterDelivery, Observable, ObservableListener } from "./core/observable.ts";
export type { DocumentationContent, DocumentationPart } from "./core/documentation.ts";
export type { DocumentViewMapping } from "./core/selections.ts";
export type {
    EditOutcome,
    SaveCapture,
    SaveRefusal,
    SaveResult,
    SaveSettlement,
    SaveWriter
} from "./core/workspace.ts";
export type { KernelCursor, KernelStatus } from "./core/kernel-cursor.ts";
