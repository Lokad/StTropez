import { editorState } from "./helpers/editor-state.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { compareText } from "../src/core/comparison.ts";
import { TextBuffer, Workspace } from "../src/index.ts";
import { findForView } from "../src/browser/find.ts";
import type { FindHost } from "../src/browser/find.ts";

test("controller and workspace notifications reject writes and defer cancellation through nested delivery", async t => {
    const errors: unknown[] = [], workspace = new Workspace({ onListenerError: error => errors.push(error) });
    const documentId = workspace.createTextResource({ title: "Source", key: { scope: "find", resource: "notifications", variant: "working" }, text: "cat" }).id;
    const view = workspace.createDocumentView(documentId), tasks = new Map<number, () => void>();
    let serial = 0;
    const owner = Object.assign(new EventTarget(), { defaultView: { performance,
        setTimeout: (work: () => void) => { tasks.set(++serial, work); return serial; }, clearTimeout: (id: number) => tasks.delete(id) } });
    const editor = { view, element: { ownerDocument: owner }, ...editorState(), activity: () => ({ input: "idle", disposed: false }),
        viewport: { revealRange: () => {} }, focus: () => {} } satisfies FindHost;
    const scope = workspace.createNotificationScope();
    const observe = t.mock.method(workspace, "createNotificationScope", () => scope);
    const find = findForView(workspace, editor);
    observe.mock.restore();
    const comparison = compareText(workspace, documentId, { buffer: TextBuffer.from("cat"), version: "one" });
    const other = new Workspace(), independent = other.createTextResource({ title: "Other", key: { scope: "find", resource: "other", variant: "working" }, text: "a" }).id;
    const write = () => workspace.edit({ documentId, expectedRevision: workspace.document(documentId).revision, origin: "human", edits: [{ from: 0, to: 0, insert: "x" }] });
    const rejected: string[] = [], attempt = (name: string, command: () => unknown) => { try { command(); } catch (error) { if (error instanceof Error && /Reentrant mutation/.test(error.message)) rejected.push(name); else errors.push(error); } };
    let attempted = false;
    const stops = [find.subscribe(() => {
        if (attempted) return; attempted = true;
        attempt("workspace", write); attempt("comparison", () => comparison.advance()); attempt("find", () => find.cancel());
        other.edit({ documentId: independent, expectedRevision: 0, origin: "human", edits: [{ from: 0, to: 1, insert: "b" }] });
    })];
    try {
        find.setQuery("cat"); assert.deepEqual(rejected, ["workspace", "comparison"]);
        assert.equal(workspace.document(documentId).revision, 0); assert.equal(other.document(independent).text(), "b");
        const seen: number[] = [];
        stops.push(workspace.subscribe(() => { seen.push(workspace.document(documentId).revision);
            attempt("after nested workspace", write); attempt("after nested find", () => find.cancel());
        }));
        write(); assert.deepEqual(seen, [1]); assert.equal(find.getSnapshot().revision, 1);
        assert.deepEqual(rejected, ["workspace", "comparison", "after nested workspace"]);
        assert.equal(find.getSnapshot().status, "searching"); assert.equal(workspace.document(documentId).text(), "xcat");
        await Promise.resolve();
        assert.equal(find.getSnapshot().status, "cancelled"); assert.equal(comparison.advance().status, "ready");
        assert.deepEqual(errors, []);
        find.dispose();
        assert.equal(scope.subscriptionCount(), 0);
        assert.throws(() => find.subscribe(() => {}), /Find controller is disposed/);
        assert.equal(scope.subscriptionCount(), 0);
    } finally {
        stops.forEach(stop => stop()); find.dispose(); comparison.dispose(); view.dispose();
        assert.equal(tasks.size, 0); assert.equal(workspace.diagnostics().subscriptions, 0); assert.equal(workspace.diagnostics().leases, 0);
    }
});

test("changing whole-word mode excludes selected substring matches", () => {
    const workspace = new Workspace(), original = "cat scatter cat_ cat", documentId = workspace.createTextResource({ title: "Source", key: { scope: "find", resource: "options", variant: "working" }, text: original }).id;
    const view = workspace.createDocumentView(documentId);
    const tasks = new Map<number, () => void>(); let serial = 0, focused = 0;
    const owner = Object.assign(new EventTarget(), { defaultView: { performance,
        setTimeout: (work: () => void) => { tasks.set(++serial, work); return serial; }, clearTimeout: (id: number) => tasks.delete(id) } });
    const editor = { view, element: { ownerDocument: owner }, ...editorState(), activity: () => ({ input: "idle", disposed: false }),
        viewport: { revealRange: () => {} }, focus: () => { focused++; } } satisfies FindHost;
    const find = findForView(workspace, editor);
    const drain = () => { for (let turns = 0; tasks.size; turns++) { assert.ok(turns < 100); const [id, work] = tasks.entries().next().value!; tasks.delete(id); work(); } };
    try {
        view.setSelection({ expectedRevision: 0, selection: { anchor: original.length, head: original.lastIndexOf("cat") } });
        const selected = view.getSnapshot().selectionSet;
        find.setQuery("cat"); drain(); assert.equal(find.getSnapshot().count, 4);
        assert.equal(find.getSnapshot().current, 3);
        const before = workspace.document(documentId), history = workspace.observeHistory(documentId).getSnapshot();
        find.setFlags({ wholeWord: true }); drain();
        assert.equal(find.getSnapshot().wholeWord, true); assert.equal(find.getSnapshot().count, 2);
        assert.equal(find.getSnapshot().current, 1); assert.equal(view.getSnapshot().selectionSet, selected);
        assert.equal(workspace.document(documentId).revision, before.revision); assert.deepEqual(workspace.observeHistory(documentId).getSnapshot(), history); assert.equal(focused, 0);
        view.setSelection({ expectedRevision: before.revision, selection: { anchor: 5, head: 8 } });
        assert.equal(find.replaceCurrent("dog").status, "done");
        assert.equal(workspace.document(documentId), before);
        assert.equal(view.getSnapshot().selection.anchor, original.lastIndexOf("cat"));
        assert.equal(find.replaceCurrent("dog").status, "done"); drain();
        assert.equal(workspace.document(documentId).revision, before.revision + 1);
        assert.equal(view.getSnapshot().selection.anchor, 0);
        assert.equal(view.getSnapshot().selection.head, 3);
        assert.equal(workspace.document(documentId).buffer.slice(0, original.length), "cat scatter cat_ dog");
        assert.equal(workspace.observeHistory(documentId).getSnapshot().undoDepth, history.undoDepth + 1);
        assert.equal(find.getSnapshot().wholeWord, true); assert.equal(find.getSnapshot().count, 1);
    } finally {
        find.dispose(); view.dispose();
        assert.equal(tasks.size, 0); assert.equal(workspace.diagnostics().views, 0); assert.equal(workspace.diagnostics().subscriptions, 0); assert.equal(workspace.diagnostics().leases, 0);
    }
});

for (const lifetime of ["destroyed", "view-disposed"] as const) for (const composing of [false, true])
    test(`current replacement stays inert after ${lifetime} with composition ${composing}`, async t => {
        const workspace = new Workspace(), documentId = workspace.createTextResource({ title: "Source", key: { scope: "find", resource: "source", variant: "working" }, text: "sample sample" }).id;
        const view = workspace.createDocumentView(documentId, { anchor: 0, head: 6 });
        const owner = Object.assign(new EventTarget(), { defaultView: { setTimeout: (work: () => void, delay: number) => Number(setTimeout(work, delay)), clearTimeout, performance } });
        // This headless facade exercises controller ownership and notifications. Real DOM/input remains browser coverage.
        let inactive = false;
        const editor = { view, element: { ownerDocument: owner }, ...editorState({ readOnlyReason: "read-only" }), activity: () => ({ input: inactive && composing ? "composing" : "idle", disposed: false }),
            viewport: { revealRange: () => { assert.equal(inactive, false, "Inactive view must not be revealed."); } },
            focus: () => { assert.equal(inactive, false, "Inactive editor must not receive focus."); } } satisfies FindHost;
        const find = findForView(workspace, editor); let stop = () => {};
        try {
            find.setQuery("sample");
            for (let turns = 0; find.getSnapshot().status !== "ready"; turns++) { assert.ok(turns < 100); await new Promise(resolve => setTimeout(resolve, 1)); }
            find.next(); assert.notEqual(find.getSnapshot().current, null); inactive = true;
            let notifications = 0;
            stop = find.subscribe(() => { notifications++; });
            if (lifetime === "destroyed") find.dispose();
            else view.dispose();
            const before = find.getSnapshot(), document = workspace.document(documentId), selected = view.getSnapshot(), history = workspace.observeHistory(documentId).getSnapshot();
            if (lifetime !== "view-disposed") assert.equal(before.current, null);
            assert.equal(before.reason, null);
            notifications = 0;
            const returned = find.replaceCurrent("changed"), after = find.getSnapshot();
            t.diagnostic(JSON.stringify({ lifetime, composing, returned, notifications, before, after }));
            assert.deepEqual(returned, { status: "stale" }); assert.strictEqual(after, before); assert.equal(notifications, 0);
            assert.strictEqual(workspace.document(documentId).buffer, document.buffer); assert.equal(workspace.document(documentId).revision, document.revision);
            assert.deepEqual(view.getSnapshot(), selected); assert.deepEqual(workspace.observeHistory(documentId).getSnapshot(), history);
        } finally {
            stop(); find.dispose(); view.dispose();
            assert.equal(workspace.diagnostics().views, 0); assert.equal(workspace.diagnostics().subscriptions, 0); assert.equal(workspace.diagnostics().leases, 0);
        }
    });

test("case options retain raw Unicode matches and literal Replace All commits in one shared history entry", () => {
    const workspace = new Workspace(), original = "K k K_ 𐐀 𐐨 café café SS ß", documentId = workspace.createTextResource({ title: "Source", key: { scope: "find", resource: "case", variant: "working" }, text: original }).id;
    const view = workspace.createDocumentView(documentId), peer = workspace.createDocumentView(documentId);
    const tasks = new Map<number, () => void>(); let serial = 0;
    const owner = Object.assign(new EventTarget(), { defaultView: { performance,
        setTimeout: (work: () => void) => { tasks.set(++serial, work); return serial; }, clearTimeout: (id: number) => tasks.delete(id) } });
    const editor = { view, element: { ownerDocument: owner }, ...editorState(), activity: () => ({ input: "idle", disposed: false }),
        viewport: { revealRange: () => {} }, focus: () => {} } satisfies FindHost;
    const find = findForView(workspace, editor), text = () => { const buffer = workspace.document(documentId).buffer; return buffer.slice(0, buffer.length); };
    const runOne = () => { const [id, work] = tasks.entries().next().value!; tasks.delete(id); work(); };
    const drain = () => { for (let turns = 0; tasks.size; turns++) { assert.ok(turns < 100); runOne(); } };
    try {
        find.setQuery("k"); assert.equal(find.getSnapshot().matchCase, true);
        find.setFlags({ matchCase: false }); drain(); assert.equal(find.getSnapshot().count, 3);
        const before = workspace.document(documentId), history = workspace.observeHistory(documentId).getSnapshot();
        find.setFlags({ matchCase: false, wholeWord: true }); drain();
        assert.equal(find.getSnapshot().count, 2); assert.equal(workspace.document(documentId), before); assert.deepEqual(workspace.observeHistory(documentId).getSnapshot(), history);
        view.setSelections({ expectedRevision: before.revision, ranges: [{ anchor: 0, head: 1 }, { anchor: original.length, head: original.length }] });
        const set = view.getSnapshot().selectionSet;
        assert.equal(find.replaceCurrent("x").status, "done");
        // A caret move while the updated match index is pending takes precedence.
        view.setSelection({ expectedRevision: workspace.document(documentId).revision, selection: { anchor: 3, head: 3 } });
        const moved = view.getSnapshot().selectionSet;
        drain(); assert.equal(text(), "x" + original.slice(1));
        assert.strictEqual(view.getSnapshot().selectionSet, moved);
        assert.equal(workspace.observeHistory(documentId).getSnapshot().undoDepth, history.undoDepth + 1);
        assert.equal(workspace.undo({ documentId, expectedRevision: workspace.document(documentId).revision }).status, "done"); drain();
        assert.equal(text(), original); assert.deepEqual(view.getSnapshot().selectionSet, set);
        find.setQuery("𐐨"); drain(); assert.equal(find.getSnapshot().count, 2); assert.equal(find.next().status, "done");
        assert.equal(view.getSnapshot().selection.anchor, original.indexOf("𐐀")); assert.equal(view.getSnapshot().selection.head, original.indexOf("𐐀") + 2);
        find.replaceAll("Ω"); drain(); assert.equal(text(), original.replace("𐐀", "Ω").replace("𐐨", "Ω"));
        assert.equal(workspace.undo({ documentId, expectedRevision: workspace.document(documentId).revision }).status, "done"); drain(); assert.equal(text(), original);
        const many = "K k K_\n".repeat(1100);
        workspace.edit({ documentId, expectedRevision: workspace.document(documentId).revision, origin: "human", edits: [{ from: 0, to: original.length, insert: many }] });
        find.setFlags({ matchCase: false, wholeWord: false }); find.setQuery("k"); drain(); assert.equal(find.getSnapshot().count, 3300);
        view.setSelection({ expectedRevision: workspace.document(documentId).revision, selection: { anchor: 0, head: 0 } });
        find.next(-1); assert.equal(view.getSnapshot().selection.anchor, many.lastIndexOf("K"));
        const revision = workspace.document(documentId).revision;
        view.setSelections({ expectedRevision: revision, ranges: [view.getSnapshot().selection, { anchor: many.length, head: many.length }] });
        const complete = view.getSnapshot().selectionSet, depth = workspace.observeHistory(documentId).getSnapshot().undoDepth;
        find.replaceAll("x");
        assert.equal(workspace.document(documentId).revision, revision + 1);
        assert.equal(text(), "x x x_\n".repeat(1100));
        assert.equal(workspace.observeHistory(documentId).getSnapshot().undoDepth, depth + 1);
        find.setFlags({ wholeWord: true }); drain();
        assert.equal(workspace.undo({ documentId, expectedRevision: workspace.document(documentId).revision }).status, "done"); drain(); assert.equal(text(), many); assert.deepEqual(view.getSnapshot().selectionSet, complete);
    } finally {
        find.dispose(); view.dispose(); peer.dispose();
        assert.equal(tasks.size, 0); assert.equal(workspace.diagnostics().subscriptions, 0); assert.equal(workspace.diagnostics().leases, 0); assert.equal(workspace.diagnostics().views, 0);
    }
});
