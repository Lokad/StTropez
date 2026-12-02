import { test } from "node:test";
import assert from "node:assert/strict";
import { runSaveBatch, TextBuffer, Workspace } from "../src/index.ts";
import { SaveHost, requireCapture } from "./fixtures/save-host.ts";
import type { SaveResponse, SaveSubmission } from "../src/index.ts";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}
function fixture() {
    const workspace = new Workspace();
    const source = workspace.createTextResource({
        title: "Same label",
        key: { scope: "scope", resource: "source", variant: "working" },
        text: "abc",
        serverVersion: "v0"
    });
    const edit = (text: string, origin: "human" | "agent" | "host" = "human") =>
        workspace.edit({
            documentId: source.documentId,
            expectedRevision: workspace.document(source.documentId).revision,
            origin,
            edits: [{ from: 0, to: workspace.document(source.documentId).text().length, insert: text }]
        });
    return { workspace, source, edit };
}

test("internal resources keep captured ownership while workspace inventories contain only host resources", async () => {
    const { workspace, source } = fixture(),
        before = workspace.getSnapshot();
    const options = { visibility: "internal" as const },
        buffer = TextBuffer.from("immutable reference");
    const reference = workspace.createTextResource({
        title: "Reference",
        key: { scope: "test", resource: "reference", variant: "one" },
        text: buffer,
        capabilities: { edit: [], save: false },
        ...options
    });
    const scratch = workspace.createTextResource({
        title: "Scratch",
        key: { scope: "test", resource: "scratch", variant: "one" },
        text: "x",
        ...options
    });
    const resourceId = reference.documentId;
    const inventory = workspace.getSnapshot();
    assert.deepEqual(
        inventory.resources.map((resource) => resource.documentId),
        [source.documentId]
    );
    assert.deepEqual(
        inventory.documents.map((document) => document.documentId),
        [source.documentId]
    );
    assert.equal(before.resources.length, 1);
    assert.equal(reference.metadata.getSnapshot().visibility, "internal");
    assert.equal(workspace.resource(resourceId), reference);
    assert.equal(workspace.document(reference.documentId).buffer, buffer);
    assert.notEqual(
        workspace.edit({
            documentId: reference.documentId,
            expectedRevision: 0,
            edits: [{ from: 0, to: 0, insert: "x" }],
            origin: "human"
        }).status,
        "done"
    );
    // Inventory visibility is independent of edit permissions.
    assert.equal(
        workspace.edit({
            documentId: scratch.documentId,
            expectedRevision: 0,
            edits: [{ from: 0, to: 1, insert: "y" }],
            origin: "human"
        }).status,
        "done"
    );
    const view = workspace.createDocumentView(reference.documentId),
        lease = workspace.acquire(reference.documentId);
    workspace.release(reference.documentId);
    await Promise.resolve();
    assert.equal(reference.metadata.getSnapshot().state, "ready");
    lease.dispose();
    await Promise.resolve();
    assert.equal(reference.metadata.getSnapshot().state, "ready");
    view.dispose();
    await Promise.resolve();
    assert.equal(reference.metadata.getSnapshot().state, "released");
    assert.throws(() => workspace.resource(resourceId), /Unknown document/);
    workspace.release(scratch.documentId, { discard: true });
    assert.deepEqual(
        workspace.getSnapshot().resources.map((resource) => resource.documentId),
        [source.documentId]
    );
    assert.equal(workspace.metrics().documents, 1);
});

test("resource keys retain exact component identity through failed creation and release", () => {
    const workspace = new Workspace(),
        foreign = new Workspace();
    const keys = [
        { scope: "a:b", resource: "c", variant: "d" },
        { scope: "a", resource: "b:c", variant: "d" },
        { scope: "a", resource: "b", variant: "c:d" },
        { scope: "a\0b", resource: "c", variant: "d" },
        { scope: "a", resource: "b\0c", variant: "d" },
        { scope: "", resource: "", variant: "" },
        { scope: "__proto__", resource: '["x", "y"]', variant: "\ud800" },
        { scope: "__proto__", resource: '["x", "y"]', variant: "\ufffd" }
    ];
    for (const key of keys) {
        const handle = workspace.createTextResource({ title: "Document", key, text: "" });
        assert.throws(
            () => workspace.createTextResource({ title: "Duplicate", key: { ...key }, text: "" }),
            /already exists/
        );
        foreign.createTextResource({ title: "Independent", key, text: "" });
        assert.deepEqual(handle.metadata.getSnapshot().key, key);
    }
    const key = { scope: "lifecycle", resource: "item", variant: "working" },
        before = workspace.getSnapshot();
    assert.throws(() => workspace.createTextResource({ title: "Bad value", key, text: NaN as never }), TypeError);
    assert.equal(workspace.getSnapshot(), before);
    const handle = workspace.createTextResource({ title: "Valid", key, text: "" }),
        capturedKey = { ...key };
    key.resource = "mutated";
    assert.deepEqual(handle.metadata.getSnapshot().key, capturedKey);
    assert.ok(Object.isFrozen(handle.metadata.getSnapshot().key));
    const lease = workspace.acquire(handle.documentId);
    workspace.release(handle.documentId);
    assert.equal(workspace.resource(handle.documentId), handle);
    lease.dispose();
    workspace.replaceText(handle.documentId, "1", { expectedRevision: 0, history: "record", origin: "human" });
    assert.throws(() => workspace.release(handle.documentId), /discard/);
    assert.throws(
        () => workspace.createTextResource({ text: "", title: "Still owned", key: capturedKey }),
        /already exists/
    );
    workspace.release(handle.documentId, { discard: true });
    const replacement = workspace.createTextResource({ title: "Replacement", key: capturedKey, text: "new" });
    assert.notEqual(replacement.documentId, handle.documentId);
    assert.throws(() => workspace.resource(handle.documentId), /Unknown document/);
    assert.equal(handle.metadata.getSnapshot().state, "released");

    const generated = new Workspace();
    // The first document consumes ID 1; the next generated variant must skip the host-owned "2".
    generated.createTextResource({ text: "", title: "Host", key: { scope: "", resource: "item", variant: "2" } });
    const next = generated.createTextResource({ text: "", title: "item" }).metadata.getSnapshot().key,
        later = generated.createTextResource({ text: "", title: "item" }).metadata.getSnapshot().key;
    assert.notEqual(next.variant, "2");
    assert.notDeepEqual(next, later);
    assert.ok(Object.isFrozen(next));
});

test("resource-key allocation and duplicate checks do not traverse the workspace inventory", (t) => {
    const workspace = new Workspace();
    for (let i = 0; i < 1000; i++)
        workspace.createTextResource({
            text: "",
            title: "Document",
            key: { scope: "many", resource: String(i), variant: "working" }
        });
    const values = Map.prototype.values;
    let visits = 0;
    Map.prototype.values = function () {
        const iterator = values.call(this),
            next = iterator.next.bind(iterator);
        iterator.next = (...args) => {
            const item = next(...args);
            if (!item.done) visits++;
            return item;
        };
        return iterator;
    };
    try {
        const key = workspace.createTextResource({ text: "", title: "New" }).metadata.getSnapshot().key;
        const creation = visits;
        visits = 0;
        assert.throws(
            () => workspace.createTextResource({ text: "", title: "Duplicate", key: { ...key } }),
            /already exists/
        );
        const duplicate = visits;
        t.diagnostic(JSON.stringify({ creation, duplicate }));
        assert.deepEqual({ creation, duplicate }, { creation: 0, duplicate: 0 });
    } finally {
        Map.prototype.values = values;
    }
});

test("scoped subscriptions keep unrelated handles and metadata stable, deliver despite errors and reject reentrant writes", () => {
    const errors: unknown[] = [],
        workspace = new Workspace({
            onListenerError: (error) => {
                errors.push(error);
                throw new Error("Reporter failed");
            }
        });
    const source = workspace.createTextResource({
        title: "Source",
        key: { scope: "probe", resource: "source", variant: "working" },
        text: "a"
    });
    const other = workspace.createTextResource({
        title: "Other",
        key: { scope: "probe", resource: "other", variant: "working" },
        text: "one"
    });
    const write = (insert: string) =>
        workspace.edit({
            documentId: source.documentId,
            expectedRevision: workspace.document(source.documentId).revision,
            origin: "human",
            edits: [{ from: 0, to: 1, insert }]
        });
    write("b"); // Make dirty before measuring unchanged metadata.
    const meta = source.metadata.getSnapshot(),
        otherSnapshot = other.getSnapshot();
    let otherCalls = 0,
        metadataCalls = 0,
        delivered = 0;
    other.subscribe(() => otherCalls++);
    source.metadata.subscribe(() => metadataCalls++);
    const observations: string[] = [];
    source.subscribe(() => {
        observations.push(workspace.document(source.documentId).text());
        throw new Error("Listener failed");
    });
    source.subscribe(() => {
        write("illegal");
    });
    const unsubscribe = source.subscribe(() => {
        delivered++;
        observations.push(workspace.document(source.documentId).text());
    });
    write("c");
    assert.deepEqual(observations, ["c", "c"]);
    assert.equal(errors.length, 2);
    assert.equal(delivered, 1);
    assert.equal(otherCalls, 0);
    assert.equal(metadataCalls, 0);
    assert.equal(source.metadata.getSnapshot(), meta);
    assert.equal(other.getSnapshot(), otherSnapshot);
    unsubscribe();
    write("d");
    assert.equal(delivered, 1);
    assert.equal(workspace.document(source.documentId).text(), "d");
});

test("deferred resource release follows final ownership and preserves later unsaved work", async () => {
    const workspace = new Workspace();
    const source = workspace.createTextResource({ title: "Reference", text: "base" });
    const view = workspace.createDocumentView(source.documentId),
        lease = workspace.acquire(source.documentId);
    workspace.release(source.documentId);
    view.dispose();
    await Promise.resolve();
    assert.equal(workspace.resource(source.documentId), source);
    assert.equal(workspace.document(source.documentId).text(), "base");
    lease.dispose();
    const replacementLease = workspace.acquire(source.documentId);
    await Promise.resolve();
    assert.equal(workspace.resource(source.documentId), source);
    replacementLease.dispose();
    await Promise.resolve();
    assert.throws(() => workspace.resource(source.documentId), /Unknown document/);
    assert.equal(source.metadata.getSnapshot().state, "released");
    lease.dispose();

    const observed = workspace.createTextResource({ title: "Observed", text: "read" });
    const observedView = workspace.createDocumentView(observed.documentId);
    workspace.release(observed.documentId);
    const stop = workspace.subscribe(() => observedView.dispose());
    const trigger = workspace.createTextResource({ title: "Trigger", text: "change" });
    stop();
    await Promise.resolve();
    assert.equal(observed.metadata.getSnapshot().state, "released");
    workspace.release(trigger.documentId);

    const edited = workspace.createTextResource({ title: "Edited", text: "base" }),
        held = workspace.acquire(edited.documentId);
    workspace.release(edited.documentId);
    workspace.edit({
        documentId: edited.documentId,
        expectedRevision: 0,
        origin: "human",
        edits: [{ from: 0, to: 0, insert: "keep " }]
    });
    held.dispose();
    await Promise.resolve();
    assert.equal(workspace.resource(edited.documentId), edited);
    assert.equal(workspace.document(edited.documentId).text(), "keep base");
    assert.throws(() => workspace.release(edited.documentId), /Explicit discard/);
    workspace.release(edited.documentId, { discard: true });
    assert.equal(edited.metadata.getSnapshot().state, "released");
    assert.equal(workspace.metrics().documents, 0);
    assert.equal(workspace.metrics().leases, 0);
});

test("a deferred discard only covers the revision the host reviewed", async () => {
    for (const origin of ["human", "host"] as const) {
        const { workspace, source, edit } = fixture();
        edit("reviewed");
        const lease = workspace.acquire(source.documentId);
        workspace.release(source.documentId, { discard: true });
        edit("later correction", origin);
        lease.dispose();
        await Promise.resolve();
        assert.equal(source.getSnapshot()?.text(), "later correction");
        workspace.release(source.documentId, { discard: true });
        assert.equal(source.getSnapshot(), undefined);
    }
});

test("capabilities reject all edit origins", () => {
    const { workspace, source, edit } = fixture();
    workspace.setCapabilities(source.documentId, { edit: [], save: false });
    for (const origin of ["human", "agent", "host"] as const)
        assert.deepEqual(edit("blocked", origin), { status: "refused", reason: "read-only" });
    assert.deepEqual(workspace.captureSave(source.documentId), { status: "refused", reason: "save-denied" });
    workspace.setCapabilities(source.documentId, { edit: ["human"], save: true });
    edit("new work");
    assert.equal(workspace.document(source.documentId).text(), "new work");
});

test("later writes and manual acknowledgements wait for earlier captures, even when submitted first", async () => {
    const { workspace, source, edit } = fixture();
    edit("first");
    const first = requireCapture(workspace.captureSave(source.documentId));
    edit("second");
    const second = requireCapture(workspace.captureSave(source.documentId));
    const third = requireCapture(workspace.captureSave(source.documentId));
    const ack = third.settle({ kind: "saved", serverVersion: "v3", canonical: "server", applyCanonical: false });
    let calls = 0;
    const write = second.run((submission) => {
        calls++;
        assert.equal(submission.expectedServerVersion, "v1");
        return { kind: "saved", serverVersion: "v2" };
    });
    await Promise.resolve();
    assert.equal(calls, 0);
    await first.settle({ kind: "saved", serverVersion: "v1" });
    await Promise.all([write, ack]);
    assert.equal(calls, 1);
    assert.equal(source.metadata.getSnapshot().serverVersion, "v3");
    assert.equal(source.metadata.getSnapshot().dirty, true);
    assert.equal(workspace.document(source.documentId).text(), "second");
    assert.equal(workspace.metrics().leases, 0);
});

test("two queued saves capture exact contents; canonical replies preserve later typing", async () => {
    const { workspace, source, edit } = fixture();
    const commands = new SaveHost(),
        responses = [deferred<SaveResponse>(), deferred<SaveResponse>()];
    const calls: SaveSubmission[] = [];
    const port = {
        save: (submission: SaveSubmission) => {
            calls.push(submission);
            return responses[calls.length - 1]!.promise;
        }
    };
    edit("first");
    const first = commands.save(workspace.captureSave(source.documentId), port);
    edit("second");
    const second = commands.save(workspace.captureSave(source.documentId), port);
    edit("human correction");
    assert.equal(workspace.metrics().leases, 2);
    await Promise.resolve();
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.text, "first");
    responses[0]!.resolve({ kind: "saved", serverVersion: "v1", canonical: "FIRST" });
    const receipt = await first;
    assert.equal(receipt.kind, "saved");
    if (receipt.kind === "saved") {
        assert.equal(receipt.receipt.submission.revision, 1);
        assert.equal(receipt.receipt.canonicalApplied, false);
    }
    await Promise.resolve();
    assert.equal(calls.length, 2);
    assert.equal(calls[1]!.text, "second");
    assert.equal(calls[1]!.expectedServerVersion, "v1");

    responses[1]!.resolve({ kind: "saved", serverVersion: "v2" });
    await second;
    assert.equal(workspace.document(source.documentId).text(), "human correction");
    assert.equal(source.metadata.getSnapshot().dirty, true);
    assert.equal(source.metadata.getSnapshot().serverVersion, "v2");
    edit("second");
    assert.equal(source.metadata.getSnapshot().dirty, false);
    assert.equal(workspace.metrics().leases, 0);
});

test("a lost receipt preserves the queued draft and a second runner cannot release the active ticket", async () => {
    const { workspace, source, edit } = fixture();
    edit("first");
    const first = requireCapture(workspace.captureSave(source.documentId));
    const reply = deferred<SaveResponse>();
    let stored = "abc";
    const writing = first.run((submission) => {
        stored = submission.text;
        return reply.promise;
    });
    await assert.rejects(first.run(() => assert.fail("second write ran")));
    assert.equal(source.metadata.getSnapshot().saveStatus, "saving");
    edit("second");
    const second = requireCapture(workspace.captureSave(source.documentId));
    reply.resolve({ kind: "unknown", serverVersion: "v1", storedValue: stored });
    const recovered = await writing;
    assert.equal(recovered.kind, "saved");
    assert.equal(stored, "first");
    assert.equal(source.metadata.getSnapshot().serverVersion, "v1");
    assert.equal(source.metadata.getSnapshot().dirty, true);
    const result = await second.run((submission) => {
        assert.equal(submission.text, "second");
        assert.equal(submission.expectedServerVersion, "v1");
        return { kind: "unknown", serverVersion: "v2", storedValue: "peer" };
    });
    assert.deepEqual(result, { kind: "conflict", serverVersion: "v2" });
    assert.equal(workspace.document(source.documentId).text(), "second");
    assert.equal(workspace.metrics().leases, 0);
});

test("a batch starts every ticket before writing and matches replies to their captured submissions", async () => {
    const { workspace, source, edit } = fixture();
    const peer = workspace.createTextResource({ title: "Peer", text: "base" });
    const capture = () => requireCapture(workspace.captureSaves([source.documentId, peer.documentId]));
    edit("submitted");
    const result = await runSaveBatch(capture(), ([first, second]) => {
        assert.ok(first && second);
        assert.equal(first.text, "submitted");
        edit("later");
        return new Map<SaveSubmission, SaveResponse>([
            [second, { kind: "conflict", serverVersion: "peer" }],
            [first, { kind: "unknown", serverVersion: "v1", storedValue: "submitted" }]
        ]);
    });
    assert.deepEqual(
        result.map((item) => item.kind),
        ["saved", "conflict"]
    );
    assert.equal(source.metadata.getSnapshot().dirty, true);
    assert.equal(source.metadata.getSnapshot().serverVersion, "v1");
    assert.equal(peer.metadata.getSnapshot().saveStatus, "conflict");
    const before = workspace.document(source.documentId);
    const canonical = await runSaveBatch(
        capture(),
        ([first, second]) =>
            new Map<SaveSubmission, SaveResponse>([
                [first!, { kind: "saved", serverVersion: "v2", canonical: "canonical", applyCanonical: false }],
                [second!, { kind: "saved", serverVersion: "v2", canonical: "adopted" }]
            ])
    );
    assert.deepEqual(
        canonical.map((r) => r.kind === "saved" && [r.receipt.savedValue, r.receipt.canonicalApplied]),
        [
            ["canonical", false],
            ["adopted", true]
        ]
    );
    assert.equal(workspace.document(source.documentId).revision, before.revision);
    assert.equal(workspace.document(source.documentId).text(), "later");
    assert.equal(source.metadata.getSnapshot().dirty, true);
    assert.equal(workspace.document(peer.documentId).text(), "adopted");
    assert.equal(peer.metadata.getSnapshot().dirty, false);
    const partial = await runSaveBatch(
        capture(),
        ([first]) => new Map([[first!, { kind: "saved", serverVersion: "v3" }]])
    );
    assert.deepEqual(
        partial.map((r) => r.kind),
        ["saved", "failed"]
    );
    assert.equal(
        partial[1]?.kind === "failed" && (partial[1].error as { code: string }).code,
        "invalid-save-batch-reply"
    );
    const predecessor = requireCapture(workspace.captureSave(peer.documentId));
    const tickets = capture();
    let writes = 0;
    const pending = runSaveBatch(tickets, () => {
        writes++;
        return new Map();
    });
    workspace.setCapabilities(source.documentId, { edit: ["host", "human"], save: false });
    await predecessor.settle({ kind: "abandoned" });
    assert.deepEqual(
        (await pending).map((r) => r.kind),
        ["failed", "failed"]
    );
    assert.equal(writes, 0);
    const empty = await runSaveBatch([], (submissions) => {
        writes++;
        assert.deepEqual(submissions, []);
        return new Map();
    });
    assert.equal(writes, 1);
    assert.deepEqual(empty, []);
    assert.equal(workspace.metrics().leases, 0);
    assert.equal(workspace.document(source.documentId).text(), "later");
    assert.equal(workspace.undo({ documentId: source.documentId, expectedRevision: before.revision }).status, "done");
    assert.equal(workspace.document(source.documentId).text(), "submitted");
});

test("canonical saves apply only without later edits or a revoked edit capability; failures/conflicts preserve the baseline", async () => {
    const { workspace, source, edit } = fixture();
    const errors: unknown[] = [],
        commands = new SaveHost((error) => errors.push(error));
    edit("local");
    const saved = await commands.save(workspace.captureSave(source.documentId), {
        save: async () => ({ kind: "saved", serverVersion: "v1", canonical: "LOCAL" })
    });
    assert.equal(saved.kind, "saved");
    assert.equal(workspace.document(source.documentId).text(), "LOCAL");
    assert.equal(source.metadata.getSnapshot().dirty, false);
    edit("retry");
    const baseline = workspace.savedBaseline(source.documentId);
    for (const reply of [
        { kind: "saved" },
        { kind: "saved", serverVersion: 7 },
        { kind: "typo", serverVersion: "v2" }
    ]) {
        const ticket = requireCapture(workspace.captureSave(source.documentId));
        await assert.rejects(
            ticket.run(() => reply as never),
            /save response/
        );
        assert.equal(workspace.savedBaseline(source.documentId), baseline);
        assert.equal(source.metadata.getSnapshot().dirty, true);
    }
    const conflict = await commands.save(workspace.captureSave(source.documentId), {
        save: async () => ({ kind: "conflict", serverVersion: "remote" })
    });
    assert.equal(conflict.kind, "conflict");
    assert.equal(source.metadata.getSnapshot().saveStatus, "conflict");
    assert.equal(source.metadata.getSnapshot().serverVersion, "v1");
    const failed = await commands.save(workspace.captureSave(source.documentId), {
        save: async () => {
            throw new Error("Synthetic transport failure");
        }
    });
    assert.equal(failed.kind, "failed");
    assert.equal(errors.length, 1);
    assert.equal(workspace.metrics().leases, 0);
    const response = deferred<SaveResponse>();
    const pending = commands.save(workspace.captureSave(source.documentId), { save: () => response.promise });
    await Promise.resolve();
    workspace.setCapabilities(source.documentId, { edit: [], save: true });
    response.resolve({ kind: "saved", serverVersion: "v2", canonical: "RETRY" });
    await pending;
    assert.equal(workspace.document(source.documentId).text(), "retry");
    assert.equal(source.metadata.getSnapshot().dirty, true);
});

test("save permission is rechecked before queued submission, and host error recovery retains the document", async () => {
    const { workspace, source, edit } = fixture();
    let calls = 0,
        errors = 0;
    const commands = new SaveHost(() => {
        errors++;
        edit("host recovery");
        throw new Error("Reporter failure");
    });
    edit("unsaved");
    const pending = commands.save(workspace.captureSave(source.documentId), {
        save: async () => {
            calls++;
            return { kind: "saved", serverVersion: "unexpected" };
        }
    });
    workspace.setCapabilities(source.documentId, { edit: ["human", "host"], save: false });
    assert.equal((await pending).kind, "failed");
    assert.equal(calls, 0);
    assert.equal(errors, 1);
    assert.equal(workspace.document(source.documentId).text(), "host recovery");
    assert.equal(source.metadata.getSnapshot().serverVersion, "v0");
    assert.equal(workspace.metrics().leases, 0);
    workspace.setCapabilities(source.documentId, { edit: ["human", "host"], save: true });
    const retry = await commands.save(workspace.captureSave(source.documentId), {
        save: async () => ({ kind: "saved", serverVersion: "v1" })
    });
    assert.equal(retry.kind, "saved");
    assert.equal(source.metadata.getSnapshot().dirty, false);
});

test("resource release delivers the final snapshot and closes every retained observable", async () => {
    const workspace = new Workspace();
    const other = workspace.createTextResource({
        title: "Other",
        key: { scope: "fixture", resource: "other", variant: "working" },
        text: "x"
    });
    let calls = 0;
    const listener = () => {
        calls++;
    };
    const first = other.subscribe(listener),
        second = other.subscribe(listener);
    assert.equal(workspace.metrics().subscriptions, 2);
    assert.equal(
        workspace.replaceText(other.documentId, "y", { expectedRevision: 0, origin: "human", history: "record" })
            .status,
        "done"
    );
    assert.equal(calls, 1);
    first();
    first();
    assert.equal(workspace.metrics().subscriptions, 1);
    assert.equal(
        workspace.replaceText(other.documentId, "z", { expectedRevision: 1, origin: "human", history: "record" })
            .status,
        "done"
    );
    assert.equal(calls, 2);
    const third = other.subscribe(listener);
    const handles = [
        other,
        other.metadata,
        workspace.observeDocument(other.documentId),
        workspace.observeHistory(other.documentId)
    ];
    let finalState = "";
    other.subscribe((afterDelivery) =>
        afterDelivery(() => {
            finalState = other.metadata.getSnapshot().state;
        })
    );
    workspace.batch(() => workspace.release(other.documentId, { discard: true }));
    await Promise.resolve();
    assert.equal(finalState, "released");
    assert.equal(other.getSnapshot(), undefined);
    assert.equal(calls, 3);
    assert.equal(workspace.metrics().subscriptions, 0);
    for (const handle of handles) assert.throws(() => handle.subscribe(listener), /Resource is disposed/);
    second();
    second();
    assert.equal(workspace.metrics().subscriptions, 0);
    third();
    assert.equal(workspace.metrics().subscriptions, 0);
});
