import type { DocumentId, DocumentSnapshot, Workspace } from "../core/workspace.ts";
import { throwStaleRequest } from "../protocol/wire.ts";
import type { LspDocumentSnapshot } from "../protocol/lsp-session.ts";
import { sameEditAuthority } from "./captured-view.ts";

export function observeProjectDocument(
    workspace: Workspace,
    expected: () => DocumentSnapshot,
    expire: () => void,
    stops: (() => void)[]
) {
    const id = expected().documentId;
    const handle = workspace.observeDocument(id);
    const metadata = workspace.resource(id).metadata;
    const permission = metadata.getSnapshot();
    const checkText = () => {
        const current = handle.getSnapshot();
        const doc = expected();
        if (current?.revision !== doc.revision || current.buffer !== doc.buffer) expire();
    };
    stops.push(
        handle.subscribe(checkText),
        metadata.subscribe(() => {
            const current = metadata.getSnapshot();
            if (current.inputPending || !sameEditAuthority(permission, current)) expire();
        })
    );
    checkText();
}

/** Keep the exact revisions and edit permissions used to interpret a provider reply. */
export function retainDocuments(
    workspace: Workspace,
    available: (documentId: DocumentId) => boolean,
    expire: () => void,
    retainedByView?: DocumentId
) {
    const documents = new Map<DocumentId, DocumentSnapshot>(),
        stops: (() => void)[] = [];
    let disposed = false;
    function include(snapshot: DocumentSnapshot | LspDocumentSnapshot) {
        const id = snapshot.documentId as DocumentId;
        const existing = documents.get(id);
        let live: DocumentSnapshot;
        try {
            live = existing ?? workspace.document(id);
        } catch {
            throwStaleRequest();
        }
        if (live.revision !== snapshot.revision || live.buffer !== snapshot.buffer || !available(id) || disposed)
            throwStaleRequest();
        if (workspace.resource(id).metadata.getSnapshot().inputPending) throwStaleRequest();
        if (existing) return;
        documents.set(id, live);
        if (id === retainedByView) return;
        stops.push(workspace.acquire(id).dispose);
        // A command can advance this snapshot with its first edit before reviewing its next one.
        observeProjectDocument(workspace, () => documents.get(id)!, expire, stops);
    }
    function capture(source: DocumentSnapshot, others: readonly DocumentSnapshot[] = []) {
        include(source);
        for (const doc of others) include(doc);
    }
    function dispose() {
        disposed = true;
        for (const stop of stops.splice(0)) stop();
        documents.clear();
    }
    return { documents, include, capture, dispose };
}
