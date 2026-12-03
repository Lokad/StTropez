import { editorClock, editorState, editorDouble } from "./editor-state.ts";
import type { DocumentView, Workspace } from "../../src/index.ts";
import { createFindController, type FindControllerOptions } from "../../src/browser/find.ts";
import type { TextEditor, TextEditorActivity } from "../../src/browser/index.ts";

type FindTestPane = Pick<TextEditor, "focus" | "onEditIntent" | "getSnapshot"> & {
    view: DocumentView;
    element: { ownerDocument: EventTarget & { defaultView: object } };
    activity: () => Pick<TextEditorActivity, "input">;
    viewport: Pick<TextEditor["viewport"], "revealRange">;
};

export function findPane(
    view: DocumentView,
    options: {
        now?: () => number;
        focus?: () => void;
        input?: () => TextEditorActivity["input"];
        readOnly?: boolean;
        reveal?: () => void;
    } = {}
) {
    const { timers: tasks, window } = editorClock(options.now);
    const owner = Object.assign(new EventTarget(), { defaultView: window });
    const editor = {
        view,
        element: { ownerDocument: owner },
        ...editorState({ readOnly: options.readOnly ?? false }),
        activity: () => ({ input: options.input?.() ?? "idle" }),
        viewport: { revealRange: options.reveal ?? (() => {}) },
        focus: options.focus ?? (() => {})
    } satisfies FindTestPane;
    const step = () => {
        const first = tasks.entries().next().value;
        if (!first) return false;
        tasks.delete(first[0]);
        first[1].run();
        return true;
    };
    const drain = () => {
        for (let turns = 0; tasks.size; turns++) {
            if (turns === 1000) throw new Error("Find work did not settle.");
            step();
        }
    };
    return { editor, owner, tasks, step, drain };
}

/** Exercise the controller against an empty painted area and the test's clock. */
export function findController(workspace: Workspace, pane: FindTestPane, options?: FindControllerOptions) {
    const owner = pane.element.ownerDocument;
    const window = Object.assign(new EventTarget(), owner.defaultView);
    const element = Object.assign(new EventTarget(), {
        currentCSSZoom: 1,
        clientHeight: 0,
        clientWidth: 0,
        clientLeft: 0,
        clientTop: 0,
        scrollLeft: 0,
        scrollTop: 0,
        getBoundingClientRect: () => ({ top: 0, left: 0 }),
        getRootNode: () => owner,
        querySelectorAll: () => [],
        ownerDocument: Object.assign(owner, { defaultView: window })
    });
    const viewport = {
        ...pane.viewport,
        element,
        flush() {},
        settings: () => ({}),
        getSnapshot: () => ({ gutterWidth: 0 })
    };
    const decorations = {
        addProvider: () => ({ invalidate() {}, dispose() {} }),
        add: () => ({ set() {}, dispose() {} })
    };
    return createFindController(
        editorDouble({
            ...pane,
            workspace,
            element: element as unknown as HTMLDivElement,
            viewport: viewport as unknown as TextEditor["viewport"],
            decorations: decorations as unknown as TextEditor["decorations"],
            signal: new AbortController().signal,
            activity: () => ({ ...pane.activity(), pendingDragScroll: false })
        }),
        options
    );
}
