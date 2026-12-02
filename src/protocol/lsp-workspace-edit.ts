import { emptyList } from "../core/empty-list.ts";
import { invalidType, invalidRange, isOffsetRange } from "../core/bounds.ts";
import { splitsTextPair, textExcerpt } from "../core/utf16.ts";
import { wireLimits, throwStaleRequest } from "./wire.ts";
import type {
    DocumentId,
    DocumentSnapshot,
    DocumentView,
    EditOrigin,
    EditRequest,
    Workspace
} from "../core/workspace.ts";
import type { EditKind } from "../core/history.ts";
import type { TextEdit } from "../core/changes.ts";
import type { LspWorkspaceEdit } from "./lsp-features.ts";
import type { LspDocumentSnapshot } from "./lsp-session.ts";

export type LspWorkspaceEditOptions = Readonly<{
    origin: EditOrigin;
    source?: string;
    /** Additional permissions required by the host, for example human approval of a host edit. */
    requiredOrigins?: readonly EditOrigin[];
    /** The captured originating view, if any. Other views still receive mapped selections. */
    view?: DocumentView;
    /** One shared history command with this kind; defaults to replace. No typing-group merge. */
    historyKind?: EditKind;
}>;

/**
 * Apply a decoded, retained text-only edit as one shared undo command. Check host intent
 * (selection, lifecycle, approval) before calling. This synchronous helper owns no leases.
 * Throws on stale identities, malformed edits or refused authority, before any mutation.
 * Returns updated snapshots only for documents whose buffers changed; an empty edit succeeds.
 */
export function applyLspWorkspaceEdit(
    workspace: Workspace,
    edit: LspWorkspaceEdit,
    { origin, source, requiredOrigins, view, historyKind = "replace" }: LspWorkspaceEditOptions
): readonly DocumentSnapshot[] {
    if (!edit.isCurrent()) throwStaleRequest();
    if (view && !workspace.ownsDocumentView(view)) throw new Error("LSP edit view does not belong to this workspace.");
    const identities = new Set<DocumentId>();
    const requests: EditRequest[] = [];
    for (const { target, edits } of edit.documents) {
        const captured = target.document;
        const document = workspace.document(captured.documentId as DocumentId);
        if (
            !target.isCurrent() ||
            target.index.buffer !== captured.buffer ||
            document.revision !== captured.revision ||
            document.buffer !== captured.buffer
        ) {
            throwStaleRequest();
        }
        if (identities.has(document.documentId)) invalidType("edit document identity");
        identities.add(document.documentId);
        if (!edits.length) continue;
        const metadata = workspace.resource(document.documentId).metadata.getSnapshot();
        if (requiredOrigins?.some((required) => !metadata.capabilities.edit.includes(required)))
            throw new Error("read-only");
        requests.push({
            documentId: document.documentId,
            expectedRevision: document.revision,
            edits,
            origin,
            ...(source === undefined ? {} : { source }),
            kind: historyKind,
            ...(view?.documentId === document.documentId ? { view } : {})
        });
    }
    if (!requests.length) return emptyList;
    // The core validates every range, revision, permission, lock and view before publishing.
    const result = workspace.editDocuments(requests);
    if (result.status === "stale") throwStaleRequest();
    if (result.status === "refused") throw new Error(result.reason);
    return Object.freeze(
        result.value.flatMap(({ documentId, revision }, i) => {
            return revision === requests[i]!.expectedRevision ? [] : [workspace.document(documentId)];
        })
    );
}

export interface LspWorkspaceEditNote {
    readonly document: string;
    readonly title: string;
    readonly revision: number;
    readonly from: number;
    readonly to: number;
    readonly before: string;
    readonly insert: string;
    readonly insertUnits: number;
    readonly context: string;
}
export interface LspEditNotes {
    readonly total: number;
    readonly notes: readonly LspWorkspaceEditNote[];
}

export function describeLspEdit(
    source: Pick<LspDocumentSnapshot, "buffer" | "revision">,
    document: string,
    title: string,
    edit: TextEdit
): LspWorkspaceEditNote {
    const { from, to, insert } = edit,
        { buffer } = source;
    let start = Math.max(0, from - 32);
    if (splitsTextPair(buffer, start)) start++;
    return Object.freeze({
        document,
        revision: source.revision,
        from,
        to,
        title: textExcerpt(title, wireLimits.previewLabelUnits),
        before: textExcerpt(buffer, 256, "…", from, to),
        insert: textExcerpt(insert, 256),
        insertUnits: insert.length,
        context:
            buffer.slice(start, from) +
            textExcerpt(buffer, wireLimits.previewContextUnits, "…", from, to) +
            textExcerpt(buffer, 32, "", to)
    });
}

/** Read notes for [first, end) across the edit's documents in provider order. */
export function readLspEditNotes(
    edit: LspWorkspaceEdit | null,
    title: (documentId: string) => string,
    first: number,
    end: number
): LspEditNotes {
    if (!isOffsetRange(first, end)) invalidRange("edit note range");
    const notes: LspWorkspaceEditNote[] = [];
    let count = 0;
    for (const change of edit?.documents ?? emptyList) {
        const from = Math.max(0, first - count),
            to = Math.min(change.edits.length, end - count);
        count += change.edits.length;
        if (from >= to) continue;
        const doc = change.target.document,
            label = title(doc.documentId);
        for (let i = from; i < to; i++) notes.push(describeLspEdit(doc, doc.documentId, label, change.edits[i]!));
    }
    return Object.freeze({ total: count, notes: Object.freeze(notes) });
}
