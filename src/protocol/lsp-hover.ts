import { hoverMethod } from "./lsp-methods.ts";
import type { LspDocumentOwner } from "./lsp-client.ts";
import { documentFeature, positionParams, type LspFeatureClient, type LspPositionRequest } from "./lsp-client.ts";
import { decodeLspHover, type LspHover } from "./lsp-features.ts";
import type { LspWorkspace } from "./lsp-workspace.ts";

export type LspHoverResult = LspHover & Readonly<{ revision: number; isCurrent: () => boolean }>;
export type LspHoverClient = LspFeatureClient<"textDocument/hover", LspPositionRequest, LspHoverResult | null>;

export function hoverClient(provider: LspWorkspace | LspDocumentOwner): LspHoverClient {
    return documentFeature(provider, hoverMethod, positionParams, (response, capture, isCurrent) => {
        const decoded = decodeLspHover(response, capture);
        return decoded && Object.freeze({ revision: capture.document.revision, ...decoded, isCurrent });
    });
}
