import { editorDouble } from "./helpers/editor-state.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { Workspace } from "../src/index.ts";
import { createNavigationHistory, type TextEditor, type ViewState } from "../src/browser/index.ts";

function pane(workspace: Workspace, name: string, head: number, top: number) {
    const id = workspace.createTextResource({
        title: name,
        key: { scope: "history", resource: name, variant: "working" },
        text: "abcdefghijkl"
    }).documentId;
    const view = workspace.createDocumentView(id, { anchor: head, head });
    const mount = new AbortController();
    let scrollTop = top;
    let composing = false;
    function captureView(): ViewState {
        const { selection, selectionSet } = view.getSnapshot();
        return { ...selection, selectionSet, scrollLeft: 7, scrollTop };
    }
    const editor = editorDouble({
        workspace,
        view,
        signal: mount.signal,
        element: { isConnected: true } as HTMLDivElement,
        activity: () => ({ input: composing ? "composing" : "idle", pendingDragScroll: false }),
        captureView,
        restoreView(state: ViewState) {
            scrollTop = state.scrollTop;
            const set = state.selectionSet!;
            return view.setSelections({
                expectedRevision: view.getSnapshot().revision,
                ranges: set.ranges,
                primary: set.primary
            })
                ? {
                      status: "done",
                      value: {
                          selection: "captured",
                          foldsRestored: false,
                          horizontalAnchorRestored: false,
                          verticalAnchorRestored: false
                      }
                  }
                : { status: "stale" };
        }
    });
    return {
        editor,
        view,
        mount,
        captureView,
        scrollTo(top: number) {
            scrollTop = top;
        },
        setComposing(value: boolean) {
            composing = value;
        }
    };
}

test("Back and Forward restore the departure selection and scroll through intervening edits", () => {
    const workspace = new Workspace();
    const history = createNavigationHistory(workspace);
    const first = pane(workspace, "first", 2, 60);
    const middle = pane(workspace, "middle", 5, 300);
    const last = pane(workspace, "last", 8, 900);
    first.view.setSelections({
        expectedRevision: 0,
        ranges: [
            { anchor: 3, head: 1 },
            { anchor: 7, head: 8 }
        ],
        primary: 1
    });
    const start = first.captureView();
    const present = (view: TextEditor["view"]) => [first, middle, last].find((pane) => pane.view === view)!.editor;
    assert.ok(history.capture(first.editor)!.visit(() => true));
    first.view.setSelection({ expectedRevision: 0, selection: { anchor: 4, head: 4 } });
    first.scrollTo(0);
    assert.ok(history.capture(middle.editor)!.visit(() => true));

    // The user moved after the second jump. Save where Back actually leaves them.
    last.view.setSelection({ expectedRevision: 0, selection: { anchor: 11, head: 8 } });
    assert.deepEqual(history.back(last.editor, present), { status: "done", value: undefined });
    last.view.setSelection({ expectedRevision: 0, selection: { anchor: 0, head: 0 } });
    last.scrollTo(0);
    assert.deepEqual(history.back(middle.editor, present), { status: "done", value: undefined });
    assert.deepEqual(first.captureView(), start);
    assert.deepEqual(history.getSnapshot(), { back: 0, forward: 2 });
    assert.ok(
        workspace.edit({
            documentId: last.view.documentId,
            expectedRevision: 0,
            origin: "host",
            edits: [{ from: 0, to: 0, insert: "abc" }]
        }).status === "done"
    );
    assert.deepEqual(history.forward(first.editor, present), { status: "done", value: undefined });
    assert.deepEqual(history.forward(middle.editor, present), { status: "done", value: undefined });
    assert.partialDeepStrictEqual(last.view.getSnapshot().selection, { anchor: 14, head: 11 });
    assert.equal(last.captureView().scrollTop, 900);
    assert.deepEqual(history.getSnapshot(), { back: 2, forward: 0 });
    history.dispose();
    for (const pane of [first, middle, last]) pane.view.dispose();
    assert.equal(workspace.metrics().subscriptions, 0);
});

test("unavailable panes and failed jumps preserve Forward until a successful new visit", () => {
    const workspace = new Workspace();
    const history = createNavigationHistory(workspace);
    const first = pane(workspace, "first", 1, 0);
    const second = pane(workspace, "second", 7, 120);
    const origin = history.capture(first.editor)!;
    assert.ok(origin.visit(() => true));
    assert.deepEqual(
        history.back(second.editor, () => first.editor),
        { status: "done", value: undefined }
    );
    const counts = history.getSnapshot();
    assert.deepEqual(
        history.forward(first.editor, () => undefined),
        { status: "refused", reason: "busy" }
    );
    second.setComposing(true);
    assert.deepEqual(
        history.forward(first.editor, () => second.editor),
        { status: "refused", reason: "busy" }
    );
    assert.equal(
        origin.visit(() => false),
        false
    );
    assert.equal(history.getSnapshot(), counts);
    second.setComposing(false);
    assert.ok(origin.visit(() => true));
    assert.deepEqual(
        history.forward(second.editor, () => first.editor),
        { status: "refused", reason: "empty" }
    );
    first.mount.abort();
    assert.equal(
        origin.visit(() => assert.fail("disposed mount opened a destination")),
        false
    );
    first.view.dispose();
    assert.deepEqual(
        history.back(second.editor, () => assert.fail("expired view was presented")),
        { status: "refused", reason: "empty" }
    );
    history.dispose();
    second.view.dispose();
    assert.equal(workspace.metrics().subscriptions, 0);
});
