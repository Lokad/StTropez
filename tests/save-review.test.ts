import test from "node:test";
import assert from "node:assert/strict";
import { Workspace } from "../src/index.ts";
import { SaveHost, savedSource, requireCapture } from "./fixtures/save-host.ts";
import type { SaveResponse, SaveSubmission } from "../src/index.ts";

test("a failed write in a multi-file save leaves only the unacknowledged file dirty", async () => {
    const workspace = new Workspace();
    const files = ["first", "second"].map((name) =>
        workspace.createTextResource({
            title: name,
            key: { scope: "project", resource: name, variant: "working" },
            text: "",
            serverVersion: "v0"
        })
    );
    for (const file of files)
        workspace.replaceText(file.documentId, "edit", {
            expectedRevision: "latest",
            origin: "human",
            history: "record"
        });
    const results = await Promise.allSettled(
        files.map((file, index) =>
            requireCapture(workspace.captureSave(file.documentId)).run(() => {
                if (index === 1) throw new Error("write failed");
                return { kind: "saved", serverVersion: "v1" };
            })
        )
    );
    assert.deepEqual(
        results.map((result) => result.status),
        ["fulfilled", "rejected"]
    );
    assert.deepEqual(
        files.map((file) => {
            const { serverVersion, dirty } = file.metadata.getSnapshot();
            return [serverVersion, dirty];
        }),
        [
            ["v1", false],
            ["v0", true]
        ]
    );
    assert.equal(workspace.metrics().leases, 0);
});

test("reviewed retry preserves the old baseline until a receipt, then keeps later typing and canonical dirty semantics", async () => {
    const commands = new SaveHost(),
        { workspace, source, edit } = savedSource();
    edit("merged  ");
    const failed = await commands.save(workspace.captureSave(source.documentId), {
        save: async (submission) => {
            assert.equal(submission.expectedServerVersion, "v0");
            return { kind: "conflict", serverVersion: "v1" };
        }
    });
    assert.equal(failed.kind, "conflict");
    assert.equal(source.metadata.getSnapshot().serverVersion, "v0");
    const revision = source.getSnapshot()!.revision;
    let resolve!: (value: SaveResponse) => void, submission: SaveSubmission | undefined;
    const saving = commands.save(workspace.captureSave(source.documentId, { revision, serverVersion: "v1" }), {
        save: (value) => {
            submission = value;
            return new Promise((done) => {
                resolve = done;
            });
        }
    });
    await Promise.resolve();
    assert.equal(submission!.expectedServerVersion, "v1");
    assert.equal(submission!.text, "merged  ");
    assert.equal(source.metadata.getSnapshot().serverVersion, "v0");
    edit("merged   later");
    resolve({ kind: "saved", serverVersion: "v2", canonical: "merged" });
    const result = await saving;
    assert.equal(result.kind, "saved");
    if (result.kind === "saved") {
        assert.equal(result.receipt.canonicalApplied, false);
        assert.equal(result.receipt.submission.revision, revision);
    }
    assert.equal(workspace.document(source.documentId).text(), "merged   later");
    assert.equal(source.metadata.getSnapshot().dirty, true);
    workspace.undo({ documentId: source.documentId, expectedRevision: source.getSnapshot()!.revision });
    assert.equal(workspace.document(source.documentId).text(), "merged  ");
    assert.equal(source.metadata.getSnapshot().dirty, true);
    edit("merged");
    assert.equal(source.metadata.getSnapshot().dirty, false);
    assert.equal(source.metadata.getSnapshot().serverVersion, "v2");
    assert.equal(workspace.metrics().leases, 0);
});

test("another remote change rejects a reviewed retry without adopting either remote version", async () => {
    const commands = new SaveHost(),
        { workspace, source, edit } = savedSource();
    edit("local");
    const reviewed = { revision: source.getSnapshot()!.revision, serverVersion: "v1" };
    const result = await commands.save(workspace.captureSave(source.documentId, reviewed), {
        save: async (submission) => {
            assert.equal(submission.expectedServerVersion, "v1");
            return { kind: "conflict", serverVersion: "v2" };
        }
    });
    assert.deepEqual(result, { kind: "conflict", serverVersion: "v2" });
    assert.equal(source.metadata.getSnapshot().serverVersion, "v0");
    assert.equal(workspace.document(source.documentId).text(), "local");
    edit("base");
    assert.equal(source.metadata.getSnapshot().dirty, false);
    assert.equal(workspace.metrics().leases, 0);
});

test("save capture validates the whole group before taking ownership", async () => {
    const { workspace, source, edit } = savedSource();
    edit("local");
    const revision = source.getSnapshot()!.revision,
        foreign = savedSource();
    assert.deepEqual(workspace.captureSave(source.documentId, { revision: revision - 1, serverVersion: "v1" }), {
        status: "stale"
    });
    assert.throws(
        () => workspace.captureSave(source.documentId, { revision: -1, serverVersion: "v1" }),
        /reviewed save/
    );
    assert.deepEqual(workspace.captureSaves([source.documentId, foreign.source.documentId]), {
        status: "refused",
        reason: "missing-document"
    });
    assert.throws(() => workspace.captureSaves([source.documentId, source.documentId]), /once/);
    assert.equal(workspace.metrics().leases, 0);
    const review = { revision, serverVersion: "v1" };
    const pending = requireCapture(workspace.captureSave(source.documentId, review));
    assert.deepEqual(workspace.captureSave(source.documentId, review), { status: "stale" });
    review.serverVersion = "later";
    await pending.run((submission) => {
        assert.equal(submission.expectedServerVersion, "v1");
        return { kind: "conflict", serverVersion: "v2" };
    });
    assert.equal(workspace.metrics().leases, 0);
});
