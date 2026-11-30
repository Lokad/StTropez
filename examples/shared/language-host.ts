import type { Workspace } from "../../src/index.ts";
import type { TextEditor } from "../../src/browser/index.ts";

export function isMountedEditor(workspace: Workspace, editor: TextEditor): boolean {
    return (
        editor.element.isConnected &&
        !editor.activity().disposed &&
        workspace.ownsDocumentView(editor.view) &&
        !!workspace.observeDocument(editor.view.documentId).getSnapshot()
    );
}
