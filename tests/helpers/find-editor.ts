import type { DocumentView, Workspace } from "../../src/index.ts";
import { createFindController, type FindControllerOptions } from "../../src/browser/find.ts";
import type { TextEditor, TextEditorActivity } from "../../src/browser/index.ts";

export type FindTestPane = Pick<TextEditor, "focus" | "onEditIntent" | "getSnapshot"> & {
    view: DocumentView;
    element: { ownerDocument: EventTarget & { defaultView: object } };
    activity: () => Pick<TextEditorActivity, "input" | "disposed">;
    viewport: Pick<TextEditor["viewport"], "revealRange">;
};

/** Exercise the controller against an empty painted area and the test's clock. */
export function findController(workspace: Workspace, pane: FindTestPane, options?: FindControllerOptions) {
    const owner = pane.element.ownerDocument;
    const window = Object.assign(new EventTarget(), owner.defaultView);
    const element = Object.assign(new EventTarget(), {
        currentCSSZoom: 1, clientHeight: 0, clientWidth: 0, clientLeft: 0, clientTop: 0, scrollLeft: 0, scrollTop: 0,
        getBoundingClientRect: () => ({ top: 0, left: 0 }), getRootNode: () => owner, querySelectorAll: () => [],
        ownerDocument: Object.assign(owner, { defaultView: window }),
    });
    const viewport = { ...pane.viewport, element, flush() {}, settings: () => ({}), getSnapshot: () => ({ gutterWidth: 0 }) };
    const decorations = { addProvider: () => ({ invalidate() {}, dispose() {} }) };
    return createFindController({ ...pane, workspace, viewport, decorations, signal: new AbortController().signal } as unknown as TextEditor, options);
}
