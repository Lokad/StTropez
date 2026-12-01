import test from "node:test";
import assert from "node:assert/strict";
import { TextBuffer, Workspace } from "../src/index.ts";
import { SaveHost, requireCapture } from "./fixtures/save-host.ts";
import type { SaveResponse, SaveSubmission, TextTransaction } from "../src/index.ts";

test("a failed write in a multi-file save leaves only the unacknowledged file dirty", async () => {
    const workspace = new Workspace();
    const files = ["first", "second"].map(name => workspace.createTextResource({
        title: name,
        key: { scope: "project", resource: name, variant: "working" },
        text: "",
        serverVersion: "v0",
    }));
    for (const file of files) workspace.replaceText(file.documentId, "edit", { expectedRevision: "latest", origin: "human", history: "record" });
    const results = await Promise.allSettled(files.map((file, index) => requireCapture(workspace.captureSave(file.documentId)).run(() => {
        if (index === 1) throw new Error("write failed");
        return { kind: "saved", serverVersion: "v1" };
    })));
    assert.deepEqual(results.map(result => result.status), ["fulfilled", "rejected"]);
    assert.deepEqual(files.map(file => {
        const { serverVersion, dirty } = file.metadata.getSnapshot();
        return [serverVersion, dirty, workspace.ownership(file.documentId).leases];
    }), [["v1", false, 0], ["v0", true, 0]]);
});

function fixture() {
    const workspace = new Workspace(), source = workspace.createTextResource({ title: "Source", key: { scope: "review", resource: "source", variant: "working" }, text: "base", serverVersion: "v0" });
    const edit = (text: string) => { const current = workspace.document(source.documentId); return workspace.edit({ documentId: current.documentId, expectedRevision: current.revision,
        origin: "human", edits: [{ from: 0, to: current.buffer.length, insert: text }] }); };
    return { workspace, source, edit, commands: new SaveHost() };
}

test("successive edits publish one revision, map other views and undo together", () => {
    const { workspace, source } = fixture(), id = source.documentId;
    const view = workspace.createDocumentView(id, { anchor: 4, head: 4 });
    const options = { origin: "host", source: "peer", history: "record" } as const;
    const changes: number[] = [];
    const stop = workspace.onDocumentChange(id, change => changes.push(change.revision));
    let captured: TextTransaction | undefined;
    const result = workspace.transact(id, tx => {
        captured = tx;
        tx.edit([{ from: 0, to: 0, insert: "!" }]);
        assert.equal(tx.buffer.slice(0, 2), "!b");
        tx.edit([{ from: 2, to: 4, insert: "XY" }]);
        assert.equal(workspace.document(id).text(), "base");
    }, { ...options, expectedRevision: 0 });
    assert.deepEqual(result, { status: "done", value: 1 });
    assert.deepEqual(changes, [1]);
    const change = workspace.document(id).change!;
    assert.equal(change.source, "peer"); assert.equal(workspace.document(id).text(), "!bXYe");
    assert.equal(TextBuffer.from("base").apply(change.edits).buffer.text(), "!bXYe");
    assert.equal(view.getSnapshot().selection.head, 5);
    assert.throws(() => captured!.edit([]), /no longer open/);
    assert.equal(workspace.observeHistory(id).getSnapshot().undoDepth, 1);
    assert.equal(workspace.undo({ documentId: id, expectedRevision: 1 }).status, "done");
    assert.equal(workspace.document(id).text(), "base"); assert.equal(view.getSnapshot().selection.head, 4);
    assert.equal(workspace.redo({ documentId: id, expectedRevision: 2 }).status, "done");
    assert.equal(workspace.document(id).text(), "!bXYe");
    assert.deepEqual(workspace.transact(id, () => assert.fail("stale callback ran"), { ...options, expectedRevision: 0 }), { status: "stale" });
    stop(); view.dispose();
});

test("an invalid second step, async callback or reentrant write cannot partially commit a transaction", async () => {
    const { workspace, source, edit } = fixture(), id = source.documentId, before = workspace.document(id);
    const options = { origin: "host", history: "reset" } as const;
    const insert = [{ from: 0, to: 0, insert: "first" }];
    let notifications = 0;
    const stop = workspace.subscribe(() => { notifications++; });
    assert.throws(() => workspace.transact(id, tx => {
        tx.edit(insert);
        assert.throws(() => tx.edit([{ from: 1000, to: 1000, insert: "x" }]), RangeError);
    }, { ...options, expectedRevision: 0 }), /failed text transaction/);
    assert.throws(() => workspace.transact(id, tx => { tx.edit(insert); edit("outside"); }, { ...options, expectedRevision: 0 }), /Reentrant/);
    assert.throws(() => workspace.transact(id, async tx => { tx.edit(insert); await Promise.resolve(); tx.edit(insert); }, { ...options, expectedRevision: 0 }), /synchronous/);
    await Promise.resolve();
    assert.equal(workspace.document(id), before); assert.equal(notifications, 0);
    assert.deepEqual(workspace.observeHistory(id).getSnapshot(), { undoDepth: 0, redoDepth: 0 }); stop();
});

test("whole-text writes retain unchanged ranges, report no-ops and guard the captured revision", () => {
    const { workspace, source } = fixture();
    const id = source.documentId, options = { expectedRevision: "latest", origin: "host", history: "record", source: "draft" } as const;
    const view = workspace.createDocumentView(id, { anchor: 4, head: 4 });
    // @ts-expect-error Untyped callers must also supply a revision before overwriting text.
    assert.throws(() => workspace.replaceText(id, "discarded", { origin: "host", history: "reset" }), /expectedRevision/);
    const changed = workspace.replaceText(id, "new base", options);
    assert.deepEqual(changed, { status: "done", value: { changed: true, revision: 1 } });
    assert.equal(view.getSnapshot().selection.head, 8);
    const current = workspace.document(id);
    assert.deepEqual(current.change?.edits, [{ from: 0, to: 0, insert: "new " }]);
    assert.equal(current.change?.source, "draft");
    assert.deepEqual(workspace.replaceText(id, TextBuffer.from("new base"), options), { status: "done", value: { changed: false, revision: 1 } });
    assert.equal(workspace.document(id), current);
    assert.deepEqual(workspace.replaceText(id, "stale", { ...options, expectedRevision: 0 }), { status: "stale" });
    assert.equal(workspace.undo({ documentId: id, expectedRevision: 1 }).status, "done");
    assert.equal(workspace.document(id).text(), "base"); assert.equal(view.getSnapshot().selection.head, 4);
    workspace.replaceText(id, "base", { ...options, history: "reset" });
    assert.equal(workspace.observeHistory(id).getSnapshot().redoDepth, 0);
    view.dispose();
});

test("whole-file replacement and saved adoption retain each pane's directed selection through undo and redo", () => {
    const { workspace, source } = fixture(), id = source.documentId;
    const options = { expectedRevision: "latest", origin: "host", history: "record" } as const;
    workspace.replaceText(id, "x = 1\n", options);
    const first = workspace.createDocumentView(id, { anchor: 0, head: 0 });
    const second = workspace.createDocumentView(id, { anchor: 6, head: 0 });
    const inner = workspace.createDocumentView(id, { anchor: 4, head: 2 });
    const endpoints = () => [first, second, inner].map(view => {
        const { anchor, head } = view.getSnapshot().selection; return [anchor, head];
    });
    assert.ok(workspace.replaceText(id, "y = 2", { ...options, view: first }).status === "done");
    assert.deepEqual(endpoints(), [[0, 0], [5, 0], [4, 2]]);
    assert.ok(workspace.undo({ documentId: id, expectedRevision: 2 }).status === "done");
    assert.deepEqual(endpoints(), [[0, 0], [6, 0], [4, 2]]);
    assert.ok(workspace.redo({ documentId: id, expectedRevision: 3 }).status === "done");
    assert.deepEqual(endpoints(), [[0, 0], [5, 0], [4, 2]]);
    assert.ok(workspace.adoptSaved(source.documentId, { expectedRevision: "latest", text: TextBuffer.from("y😀!2"), serverVersion: "v2", history: "record" }).status === "done");
    assert.deepEqual(endpoints(), [[0, 0], [5, 0], [4, 1]]);
    assert.ok(workspace.undo({ documentId: id, expectedRevision: 5 }).status === "done");
    assert.deepEqual(endpoints(), [[0, 0], [5, 0], [4, 2]]);
    assert.ok(workspace.editDocuments([{ documentId: id, text: "", origin: "host", expectedRevision: 6 }]).status === "done");
    assert.deepEqual(endpoints(), [[0, 0], [0, 0], [0, 0]]);
    assert.ok(workspace.editDocuments([{ documentId: id, text: "again", origin: "host", expectedRevision: 7,
        view: first, selection: { anchor: 5, head: 1 } }]).status === "done");
    assert.deepEqual(endpoints(), [[5, 1], [0, 0], [0, 0]]);
});

test("adopting a saved buffer publishes the revision, authority and mapped view together", () => {
    const { workspace, source, edit } = fixture();
    edit("head\n  child\nend");
    const view = workspace.createDocumentView(source.documentId, { anchor: 13, head: 16 });
    view.folding.setRanges(view.folding.getSnapshot(), [{ id: "h", from: 0, to: 12, collapsed: true }]);
    const old = workspace.document(source.documentId);
    const saved = old.buffer.replace(0, 0, "note\n");
    const observed: unknown[] = [];
    const stop = workspace.onDocumentChange(source.documentId, change => observed.push({
        edits: change.edits, source: change.source, saved: source.metadata.getSnapshot().serverVersion,
        dirty: source.metadata.getSnapshot().dirty, selection: view.getSnapshot().selection,
        folded: view.folding.getSnapshot().index.collapsedCount
    }));
    const adopted = workspace.adoptSaved(source.documentId, { expectedRevision: "latest", text: saved, serverVersion: "v2", history: "record", source: "review" });
    stop();
    assert.deepEqual(adopted, { status: "done", value: 2 });
    assert.deepEqual(observed, [{ edits: [{ from: 0, to: 0, insert: "note\n" }], source: "review", saved: "v2",
        dirty: false, selection: { anchor: 18, head: 21, anchorAffinity: "after", headAffinity: "before" }, folded: 1 }]);
    assert.equal(workspace.document(source.documentId).buffer, saved);
    const doc = workspace.document(source.documentId), selection = view.getSnapshot(), folding = view.folding.getSnapshot();
    assert.deepEqual(workspace.adoptSaved(source.documentId, { text: TextBuffer.from("note\nhead\n  child\nend"), serverVersion: "v3", history: "record", expectedRevision: 2 }),
        { status: "done", value: 2 });
    assert.equal(workspace.document(source.documentId), doc); assert.equal(view.getSnapshot(), selection); assert.equal(view.folding.getSnapshot(), folding);
    assert.equal(source.metadata.getSnapshot().serverVersion, "v3");
    assert.equal(workspace.undo({ documentId: source.documentId, expectedRevision: 2 }).status, "done");
    assert.equal(workspace.document(source.documentId).buffer, old.buffer);
    assert.equal(source.metadata.getSnapshot().dirty, true);
    assert.deepEqual(workspace.adoptSaved(source.documentId, { text: saved, serverVersion: "late", history: "reset", expectedRevision: 2 }),
        { status: "stale" });
    assert.equal(workspace.document(source.documentId).buffer, old.buffer); assert.equal(source.metadata.getSnapshot().serverVersion, "v3");
    assert.equal(workspace.redo({ documentId: source.documentId, expectedRevision: 3 }).status, "done");
    assert.equal(source.metadata.getSnapshot().dirty, false);
    workspace.adoptSaved(source.documentId, { expectedRevision: "latest", text: saved, serverVersion: "v4", history: "reset" });
    assert.equal(workspace.observeHistory(source.documentId).getSnapshot().undoDepth, 0);
    view.dispose();
});

test("reviewed documents adopt together, reject a stale participant and share Undo", () => {
    const { workspace, source, edit } = fixture(); edit("local");
    const helper = workspace.createTextResource({ title: "Helper", key: { scope: "review", resource: "helper", variant: "working" }, text: "helper", serverVersion: "v0" });
    const first = { documentId: source.documentId, expectedRevision: 1, text: "remote", serverVersion: "v2" };
    const second = { documentId: helper.documentId, expectedRevision: 0, text: "remote helper", serverVersion: "v2" };
    const options = { history: "record" as const };
    const original = source.getSnapshot(), undo = workspace.observeHistory(source.documentId).getSnapshot();
    assert.deepEqual(workspace.adoptSavedDocuments([first, { ...second, expectedRevision: 1 }], options), { status: "stale" });
    const lease = workspace.acquire(helper.documentId, { preventReload: true });
    assert.deepEqual(workspace.adoptSavedDocuments([first, second], options), { status: "refused", reason: "not-ready" }); lease.release();
    assert.equal(source.getSnapshot(), original); assert.equal(workspace.observeHistory(source.documentId).getSnapshot(), undo);
    const observed: string[][] = [];
    const stop = workspace.subscribe(() => observed.push([source, helper].map(file => workspace.document(file.documentId).text())));
    assert.equal(workspace.adoptSavedDocuments([first, second], options).status, "done"); stop();
    assert.deepEqual(observed, [["remote", "remote helper"]]);
    assert.equal(workspace.undo({ documentId: helper.documentId, expectedRevision: 1 }).status, "done");
    assert.deepEqual([source, helper].map(file => [workspace.document(file.documentId).text(), file.metadata.getSnapshot().serverVersion, file.metadata.getSnapshot().dirty]),
        [["local", "v2", true], ["helper", "v2", true]]);
    assert.equal(workspace.redo({ documentId: source.documentId, expectedRevision: 3 }).status, "done");
    for (const file of [source, helper]) assert.equal(file.metadata.getSnapshot().dirty, false);
});

test("a reviewed batch can mark local text saved while changing another document", () => {
    const { workspace, source, edit } = fixture(); edit("local");
    const helper = workspace.createTextResource({ title: "Other", key: { scope: "review", resource: "other", variant: "working" }, text: "old" });
    const doc = workspace.document(source.documentId), versions = [
        { documentId: helper.documentId, text: "new", serverVersion: "v2", expectedRevision: 0 },
        { documentId: source.documentId, text: doc.buffer, serverVersion: "v2", expectedRevision: doc.revision },
    ];
    const changes: string[] = [];
    const stop = workspace.onDocumentChange(source.documentId, () => changes.push("source"));
    assert.deepEqual(workspace.adoptSavedDocuments(versions, { history: "record" }), { status: "done", value: [{ documentId: helper.documentId, revision: 1 }, { documentId: source.documentId, revision: doc.revision }] });
    assert.equal(source.metadata.getSnapshot().dirty, false); assert.equal(workspace.document(source.documentId), doc);
    assert.ok(workspace.undo({ documentId: helper.documentId, expectedRevision: 1 }).status === "done");
    assert.equal(workspace.document(helper.documentId).text(), "old"); assert.equal(workspace.document(source.documentId), doc);
    assert.deepEqual(changes, []); stop();
});

test("saved text respects outstanding saves, reload reservations and dirty read-only work", async () => {
    const { workspace, source, edit } = fixture();
    const next = { expectedRevision: "latest" as const, text: "replacement", serverVersion: "v2", history: "reset" as const };
    edit("local");
    const state = source.getSnapshot(), ticket = requireCapture(workspace.captureSave(source.documentId));
    assert.notEqual(workspace.adoptSaved(source.documentId, next).status, "done"); await ticket.settle({ kind: "abandoned" });
    const lease = workspace.acquire(source.documentId, { preventReload: true });
    assert.notEqual(workspace.adoptSaved(source.documentId, next).status, "done"); lease.release();
    assert.equal(source.getSnapshot().revision, state.revision);
    workspace.setCapabilities(source.documentId, { edit: [], save: false });
    assert.deepEqual(workspace.adoptSaved(source.documentId, next), { status: "refused", reason: "read-only" });
    assert.equal(workspace.document(source.documentId).buffer.slice(0, 5), "local");
});

test("reviewed retry preserves the old baseline until a receipt, then keeps later typing and canonical dirty semantics", async () => {
    const { workspace, source, edit, commands } = fixture(); edit("merged  ");
    const failed = await commands.save(workspace.captureSave(source.documentId), { save: async submission => { assert.equal(submission.expectedServerVersion, "v0"); return { kind: "conflict", serverVersion: "v1" }; } });
    assert.equal(failed.kind, "conflict"); assert.equal(source.metadata.getSnapshot().serverVersion, "v0");
    const revision = source.getSnapshot().revision;
    let resolve!: (value: SaveResponse) => void, submission: SaveSubmission | undefined;
    const saving = commands.save(workspace.captureSave(source.documentId, { revision, serverVersion: "v1" }), { save: value => { submission = value; return new Promise(done => { resolve = done; }); } });
    await Promise.resolve(); assert.equal(submission!.expectedServerVersion, "v1"); assert.equal(submission!.text, "merged  ");
    assert.equal(source.metadata.getSnapshot().serverVersion, "v0");
    edit("merged   later"); resolve({ kind: "saved", serverVersion: "v2", canonical: "merged" });
    const result = await saving; assert.equal(result.kind, "saved");
    if (result.kind === "saved") { assert.equal(result.receipt.canonicalApplied, false); assert.equal(result.receipt.submission.revision, revision); }
    assert.equal(workspace.document(source.documentId).text(), "merged   later"); assert.equal(source.metadata.getSnapshot().dirty, true);
    workspace.undo({ documentId: source.documentId, expectedRevision: source.getSnapshot().revision });
    assert.equal(workspace.document(source.documentId).text(), "merged  "); assert.equal(source.metadata.getSnapshot().dirty, true);
    edit("merged"); assert.equal(source.metadata.getSnapshot().dirty, false); assert.equal(source.metadata.getSnapshot().serverVersion, "v2");
    assert.equal(workspace.ownership(source.documentId).leases, 0);
});

test("another remote change rejects a reviewed retry without adopting either remote version", async () => {
    const { workspace, source, edit, commands } = fixture(); edit("local");
    const reviewed = { revision: source.getSnapshot().revision, serverVersion: "v1" };
    const result = await commands.save(workspace.captureSave(source.documentId, reviewed), { save: async submission => { assert.equal(submission.expectedServerVersion, "v1"); return { kind: "conflict", serverVersion: "v2" }; } });
    assert.deepEqual(result, { kind: "conflict", serverVersion: "v2" }); assert.equal(source.metadata.getSnapshot().serverVersion, "v0");
    assert.equal(workspace.document(source.documentId).text(), "local");
    edit("base"); assert.equal(source.metadata.getSnapshot().dirty, false); assert.equal(workspace.ownership(source.documentId).leases, 0);
});

test("save capture validates the whole group before taking ownership", async () => {
    const { workspace, source, edit } = fixture();
    edit("local");
    const revision = source.getSnapshot().revision, foreign = fixture();
    assert.deepEqual(workspace.captureSave(source.documentId, { revision: revision - 1, serverVersion: "v1" }), { status: "stale" });
    assert.throws(() => workspace.captureSave(source.documentId, { revision: -1, serverVersion: "v1" }), /reviewed save/);
    assert.deepEqual(workspace.captureSaves([source.documentId, foreign.source.documentId]), { status: "refused", reason: "not-ready" });
    assert.throws(() => workspace.captureSaves([source.documentId, source.documentId]), /once/);
    assert.equal(workspace.ownership(source.documentId).leases, 0);
    const review = { revision, serverVersion: "v1" };
    const pending = requireCapture(workspace.captureSave(source.documentId, review));
    assert.deepEqual(workspace.captureSave(source.documentId, review), { status: "stale" });
    review.serverVersion = "later";
    await pending.run(submission => {
        assert.equal(submission.expectedServerVersion, "v1");
        return { kind: "conflict", serverVersion: "v2" };
    });
    assert.equal(workspace.ownership(source.documentId).leases, 0);
});
