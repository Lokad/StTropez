import { LSPErrorCodes } from "vscode-languageserver-protocol/node.js";
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { Workspace, TextBuffer } from "../src/index.ts";
import type { DocumentSnapshot, TextEdit } from "../src/index.ts";
import { applyLspWorkspaceEdit, readLspEditNotes } from "../src/protocol/lsp-workspace-edit.ts";
import { LspLineIndex, RpcError } from "../src/protocol/index.ts";
import type { LspWorkspaceEdit } from "../src/protocol/index.ts";

function fixture(t: TestContext, text = "alpha\nbeta") {
    const workspace = new Workspace(),
        resources = ["Source", "Unmounted"].map((name) =>
            workspace.createTextResource({
                title: name,
                key: { scope: "edit", resource: name, variant: "working" },
                text
            })
        );
    const documents = resources.map((resource) => workspace.document(resource.documentId));
    const leases = resources.map((resource) => workspace.acquire(resource.documentId));
    t.after(() => {
        leases.forEach((lease) => lease.dispose());
        resources.forEach((resource) => workspace.release(resource.documentId, { discard: true }));
        assert.equal(workspace.metrics().leases, 0);
    });
    return { workspace, resources, documents };
}
async function capture(
    documents: readonly DocumentSnapshot[],
    edits: readonly (readonly TextEdit[])[]
): Promise<LspWorkspaceEdit> {
    return Object.freeze({
        isCurrent: () => true,
        documents: Object.freeze(
            await Promise.all(
                documents.map(async (doc, i) =>
                    Object.freeze({
                        target: Object.freeze({
                            document: Object.freeze({
                                documentId: doc.documentId,
                                revision: doc.revision,
                                buffer: doc.buffer,
                                uri: `host+opaque:${doc.documentId}`,
                                languageId: "generic"
                            }),
                            index: await LspLineIndex.create(doc.buffer, async () => {}),
                            version: null,
                            isCurrent: () => true
                        }),
                        edits: Object.freeze(edits[i]!.map((edit) => Object.freeze(edit)))
                    })
                )
            )
        )
    });
}
const stale = (error: unknown) => error instanceof RpcError && error.code === LSPErrorCodes.ContentModified;

test("decoded workspace edits bind exact resources and share undo with an unmounted target", async (t) => {
    const f = fixture(t),
        [a, b] = f.documents as [DocumentSnapshot, DocumentSnapshot],
        view = f.workspace.createDocumentView(a.documentId);
    view.setSelections({
        expectedRevision: a.revision,
        ranges: [
            { anchor: 1, head: 3 },
            { anchor: 8, head: 6 }
        ],
        primary: 1
    });
    const selections = view.getSnapshot().selectionSet,
        plan = await capture(f.documents, [[{ from: 0, to: 5, insert: "longer" }], [{ from: 6, to: 10, insert: "B" }]]);
    const transactions: (readonly (number | undefined)[])[] = [];
    const stop = f.workspace.observeDocument(a.documentId).subscribe(() => {
        // Every participant has committed before the first document observer is delivered.
        transactions.push([
            f.workspace.document(a.documentId).change?.transactionId,
            f.workspace.document(b.documentId).change?.transactionId
        ]);
    });
    try {
        const changed = applyLspWorkspaceEdit(f.workspace, plan, {
            origin: "host",
            source: "rename",
            requiredOrigins: ["human"],
            historyKind: "refactor",
            view
        });
        assert.ok(Object.isFrozen(changed));
        assert.deepEqual(
            changed.map((doc) => doc.documentId),
            [a.documentId, b.documentId]
        );
        assert.ok(changed.every((doc) => doc.change?.kind === "refactor" && doc.change.source === "rename"));
        assert.equal(changed[0], f.workspace.document(a.documentId));
        assert.equal(changed[1]!.buffer.slice(0, 7), "alpha\nB");
        const afterSelections = view.getSnapshot().selectionSet;
        assert.equal(afterSelections.ranges.length, 2);
        assert.equal(afterSelections.primary, 1);
        assert.equal(f.workspace.observeHistory(a.documentId).getSnapshot().undoDepth, 1);
        assert.equal(f.workspace.observeHistory(b.documentId).getSnapshot().undoDepth, 1);
        assert.throws(() => applyLspWorkspaceEdit(f.workspace, plan, { origin: "host" }), stale);
        assert.ok(
            f.workspace.undo({ documentId: b.documentId, expectedRevision: changed[1]!.revision }).status === "done"
        );
        assert.equal(f.workspace.document(a.documentId).buffer, a.buffer);
        assert.equal(f.workspace.document(b.documentId).buffer, b.buffer);
        assert.deepEqual(view.getSnapshot().selectionSet, selections);
        assert.ok(
            f.workspace.redo({
                documentId: a.documentId,
                expectedRevision: f.workspace.document(a.documentId).revision
            }).status === "done"
        );
        assert.deepEqual(view.getSnapshot().selectionSet, afterSelections);
        assert.equal(transactions.length, 3);
        assert.ok(transactions.every(([left, right]) => left !== undefined && left === right));
    } finally {
        stop();
        view.dispose();
    }
});

test("workspace-edit preflight and core validation refuse a bad last target without partial mutation", async (t) => {
    const f = fixture(t),
        plan = await capture(
            f.documents,
            f.documents.map(() => [{ from: 0, to: 5, insert: "changed" }])
        );
    const [first, last] = plan.documents,
        options = { origin: "host" as const, requiredOrigins: ["human" as const] };
    const withLast = (change: typeof last): LspWorkspaceEdit => ({ ...plan, documents: [first!, change!] });
    const unchanged = () => {
        for (const doc of f.documents) {
            assert.equal(f.workspace.document(doc.documentId).buffer, doc.buffer);
            assert.equal(f.workspace.document(doc.documentId).revision, doc.revision);
            assert.equal(f.workspace.observeHistory(doc.documentId).getSnapshot().undoDepth, 0);
        }
    };
    const reject = (edit: LspWorkspaceEdit, pattern: RegExp | typeof stale) => {
        assert.throws(() => applyLspWorkspaceEdit(f.workspace, edit, options), pattern);
        unchanged();
    };
    reject({ ...plan, isCurrent: () => false }, stale);
    reject(withLast({ ...last!, target: { ...last!.target, isCurrent: () => false } }), stale);
    reject(withLast({ ...last!, target: { ...last!.target, index: first!.target.index } }), stale);
    for (const patch of [
        { documentId: first!.target.document.documentId },
        { revision: 1 },
        { buffer: TextBuffer.from("alpha\nbeta") }
    ]) {
        reject(
            withLast({ ...last!, target: { ...last!.target, document: { ...last!.target.document, ...patch } } }),
            stale
        );
    }
    reject(withLast({ ...last!, edits: [{ from: 0, to: 1000, insert: "invalid" }] }), /range|bound|length/i);
    reject({ ...plan, documents: [...plan.documents, first!] }, /edit document identity/);
    f.workspace.setCapabilities(f.resources[1]!.documentId, { edit: ["host"], save: true });
    reject(plan, /read-only/);
    f.workspace.setCapabilities(f.resources[1]!.documentId, { edit: ["human"], save: true });
    reject(plan, /read-only/);
    f.workspace.setCapabilities(f.resources[1]!.documentId, { edit: ["human", "host"], save: true });
    const foreign = new Workspace(),
        foreignId = foreign.createTextResource({
            title: "Foreign",
            key: { scope: "foreign", resource: "source", variant: "working" },
            text: "text"
        }).documentId,
        foreignView = foreign.createDocumentView(foreignId);
    try {
        assert.throws(() => applyLspWorkspaceEdit(f.workspace, plan, { ...options, view: foreignView }), /view/);
        unchanged();
    } finally {
        foreignView.dispose();
    }
    const empty = await capture(f.documents, [[], []]);
    assert.deepEqual(applyLspWorkspaceEdit(f.workspace, empty, options), []);
    unchanged();
    const same = await capture(
        f.documents,
        f.documents.map(() => [{ from: 0, to: 5, insert: "alpha" }])
    );
    assert.deepEqual(applyLspWorkspaceEdit(f.workspace, same, options), []);
    unchanged();
});

test("workspace edit notes read only the requested ordinals and bound wide replacement excerpts", async (t) => {
    const left = "prefix🙂" + "p".repeat(31);
    const body = "a".repeat(127) + "\r\n" + "b".repeat(126) + "🙂" + "c".repeat(1_000);
    const right = "q".repeat(31) + "🙂end";
    const f = fixture(t, left + body + right);
    const edits = Array.from({ length: 66 }, (_, i) => ({ from: i * 11, to: i * 11 + 1, insert: "X" }));
    const replacement = {
        from: left.length,
        to: left.length + body.length,
        insert: "Y".repeat(255) + "🙂".repeat(8_000)
    };
    const plan = await capture(f.documents, [edits, [replacement]]);
    const titles: string[] = [],
        title = (id: string) => {
            titles.push(id);
            return "T".repeat(127) + "🙂";
        };
    const first = readLspEditNotes(plan, title, 2, 11);
    assert.equal(first.total, 67);
    assert.equal(first.notes.length, 9);
    assert.deepEqual(titles, [f.documents[0]!.documentId]);
    titles.length = 0;
    const second = readLspEditNotes(plan, title, 64, 72);
    assert.equal(second.total, 67);
    assert.equal(second.notes.length, 3);
    assert.deepEqual(
        titles,
        f.documents.map((doc) => doc.documentId)
    );
    assert.equal(second.notes[0]!.from, 64 * 11);
    const wide = second.notes[2]!;
    assert.equal(wide.title, "T".repeat(127));
    assert.equal(wide.before, body.slice(0, 255) + "…");
    assert.equal(wide.insert, "Y".repeat(255));
    assert.equal(wide.context, "p".repeat(31) + "a".repeat(127) + "…" + "q".repeat(31));
    assert.equal(wide.insertUnits, replacement.insert.length);
    assert.equal(wide.from, replacement.from);
    assert.equal(wide.to, replacement.to);
    assert.ok(Object.isFrozen(second) && Object.isFrozen(second.notes) && second.notes.every(Object.isFrozen));
    titles.length = 0;
    assert.deepEqual(readLspEditNotes(plan, title, 12, 12), { total: 67, notes: [] });
    assert.deepEqual(readLspEditNotes(plan, title, 80, 81).notes, []);
    assert.deepEqual(titles, []);
    assert.throws(() => readLspEditNotes(plan, title, -1, 4), RangeError);
    assert.throws(() => readLspEditNotes(plan, title, 3, 2), RangeError);
});
