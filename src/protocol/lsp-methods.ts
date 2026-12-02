import type { LspDocumentFeature, LspSessionSnapshot } from "./lsp-session.ts";
export const registerCapabilityMethod = "client/registerCapability";
export const unregisterCapabilityMethod = "client/unregisterCapability";
export const codeActionMethod = "textDocument/codeAction";
export const colorPresentationMethod = "textDocument/colorPresentation";
export const completionMethod = "textDocument/completion";
export const definitionMethod = "textDocument/definition";
export const didChangeMethod = "textDocument/didChange";
export const didCloseMethod = "textDocument/didClose";
export const didOpenMethod = "textDocument/didOpen";
export const documentColorMethod = "textDocument/documentColor";
export const documentHighlightMethod = "textDocument/documentHighlight";
export const documentLinkMethod = "textDocument/documentLink";
export const foldingRangeMethod = "textDocument/foldingRange";
export const hoverMethod = "textDocument/hover";
export const referencesMethod = "textDocument/references";
export const renameMethod = "textDocument/rename";
export const signatureHelpMethod = "textDocument/signatureHelp";
export const applyEditMethod = "workspace/applyEdit";
export const executeCommandMethod = "workspace/executeCommand";
export const prepareRenameMethod = "textDocument/prepareRename";
export const publishDiagnosticsMethod = "textDocument/publishDiagnostics";

export function featureChanged(
    before: LspSessionSnapshot | undefined,
    after: LspSessionSnapshot,
    method: LspDocumentFeature
) {
    return (
        before?.phase !== after.phase ||
        before.epoch !== after.epoch ||
        before.registrationVersion(method) !== after.registrationVersion(method)
    );
}
