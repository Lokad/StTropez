import { updateBinding, type LspDocument, type LspSession } from "../../src/protocol/lsp-session.ts";
import type { TextBuffer, TextEdit } from "../../src/index.ts";

export function changeBinding(
    session: LspSession,
    document: LspDocument,
    change: { expectedRevision: number; revision: number; buffer: TextBuffer; edits?: readonly TextEdit[] }
) {
    const { expectedRevision, revision, buffer, edits } = change;
    session[updateBinding](document, expectedRevision, revision, buffer, (before) => edits && { before, edits });
}
