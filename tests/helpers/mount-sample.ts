import { Workspace } from "../../src/index.ts";
import { mountTextEditor, type TextEditorOptions } from "../../src/browser/index.ts";

export function mountSample(text: string, css: string, options: TextEditorOptions & { retainView?: boolean } = {}) {
    const { retainView, ...settings } = options;
    const workspace = new Workspace();
    const resource = workspace.createTextResource({
        title: "Source",
        key: { scope: "test", resource: "source", variant: "working" },
        text
    });
    const host = document.body.appendChild(document.createElement("main"));
    host.style.cssText = css;
    const id = resource.documentId;
    const editor = mountTextEditor(host, workspace, retainView ? workspace.createDocumentView(id) : id, settings);
    return { workspace, resource, id, editor, host, view: editor.view };
}
