import type { DocumentId } from "../core/workspace.ts";
import type { LspWorkspaceEdit } from "../protocol/lsp-features.ts";
import { readLspEditNotes } from "../protocol/lsp-workspace-edit.ts";
import { retainDocuments } from "./retained-documents.ts";
import { throwStaleRequest } from "../protocol/wire.ts";
import type { TextEditor } from "./text-editor.ts";

/** The view capture retains the origin. A preview also retains its project and any loaded edit targets. */
export function retainEditProject(
    editor: TextEditor,
    available: (documentId: DocumentId) => boolean,
    expire: () => void
) {
    const { workspace, view } = editor,
        project = retainDocuments(workspace, available, expire, view.documentId);
    function includeEdit(edit: LspWorkspaceEdit) {
        for (const change of edit.documents) {
            if (!change.target.isCurrent()) throwStaleRequest();
            project.include(change.target.document);
        }
    }
    const title = (id: string) => project.documents.get(id as DocumentId)!.title;
    const readEdits = (edit: LspWorkspaceEdit | null, first: number, end: number) =>
        readLspEditNotes(edit, title, first, end);
    return { ...project, includeEdit, readEdits };
}

export function writableEdit(editor: TextEditor, edit: LspWorkspaceEdit | null) {
    return (edit?.documents ?? []).every(
        (change) => !change.edits.length || writableDocument(editor, change.target.document.documentId as DocumentId)
    );
}

export function writableDocument(editor: TextEditor, documentId: DocumentId) {
    if (documentId === editor.view.documentId && editor.getSnapshot().readOnly) return false;
    const metadata = editor.workspace.resource(documentId).metadata.getSnapshot();
    return (
        !metadata.inputPending &&
        metadata.capabilities.edit.includes("human") &&
        metadata.capabilities.edit.includes("host")
    );
}
