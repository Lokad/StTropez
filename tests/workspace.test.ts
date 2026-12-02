import { bufferReads } from "./buffer-reads.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Workspace } from "../src/index.ts";
import { applyTextEdits } from "../src/core/changes.ts";
import type { DocumentChange, TextEdit } from "../src/index.ts";

function fixture() {
    const workspace = new Workspace();
    const documentId = workspace.createTextResource({
        title: "Sample",
        key: { scope: "demo", resource: "sample", variant: "working" },
        text: "abc"
    }).documentId;
    return { workspace, documentId };
}

test("language changes publish a new document identity without replaying an edit", () => {
    const { workspace, documentId } = fixture(),
        changes: DocumentChange[] = [];
    const resource = workspace.resource(documentId),
        view = workspace.createDocumentView(documentId);
    const stop = workspace.onDocumentChange(documentId, (change) => changes.push(change));
    assert.ok(
        workspace.edit({ documentId, expectedRevision: 0, edits: [{ from: 0, to: 0, insert: "!" }], origin: "human" })
            .status === "done"
    );
    const before = workspace.document(documentId),
        history = workspace.observeHistory(documentId).getSnapshot(),
        selection = view.getSnapshot();
    const metadata = resource.metadata.getSnapshot();
    const pair = { uri: "project:source%2Fone", languageId: "generic" };
    workspace.setDocumentLanguage(documentId, pair);
    const linked = workspace.document(documentId);
    assert.equal(before.language, null);
    assert.equal(resource.metadata.getSnapshot(), metadata);
    assert.deepEqual(linked.language, pair);
    assert.ok(Object.isFrozen(linked.language));
    workspace.setDocumentLanguage(documentId, { ...pair });
    pair.uri = "project:two";
    assert.equal(workspace.document(documentId), linked);
    assert.equal(linked.language!.uri, "project:source%2Fone");
    workspace.setDocumentLanguage(documentId, null);
    const excluded = workspace.document(documentId);
    assert.equal(excluded.language, null);
    assert.equal(excluded.change, before.change);
    assert.equal(excluded.buffer, before.buffer);
    assert.equal(excluded.revision, before.revision);
    assert.equal(view.getSnapshot(), selection);
    assert.equal(workspace.observeHistory(documentId).getSnapshot(), history);
    assert.deepEqual(changes, [before.change]);
    const late: DocumentChange[] = [],
        detach = workspace.onDocumentChange(documentId, (change) => late.push(change));
    workspace.batch(() => {
        workspace.setDocumentLanguage(documentId, pair);
        workspace.edit({
            documentId,
            expectedRevision: before.revision,
            edits: [{ from: 0, to: 0, insert: "?" }],
            origin: "human"
        });
        workspace.setDocumentLanguage(documentId, null);
    });
    assert.deepEqual(late, [workspace.document(documentId).change]);
    assert.deepEqual(changes, [before.change, ...late]);
    detach();
    stop();
    view.dispose();
});

test("URI lookup selects one visible ready document and release belongs to its captured lifetime", async () => {
    const workspace = new Workspace();
    const key = (variant: string) => ({ scope: "project", resource: "source", variant });
    const language = { uri: "project:a%2Fb", languageId: "fixture" };
    const options = language;
    const first = workspace.createTextResource({ title: "Work", key: key("work"), text: "one", ...options });
    workspace.createTextResource({
        title: "Preview",
        key: key("internal"),
        text: "copy",
        ...options,
        visibility: "internal"
    });
    const events: string[] = [];
    const watch = (id: typeof first.documentId) =>
        workspace.onDocumentChange(
            id,
            (change) => events.push(change.kind),
            (after) => {
                events.push("released " + id);
                after(() => events.push("after " + id));
            }
        );
    const stop = watch(first.documentId);
    const unsubscribe = watch(first.documentId);
    unsubscribe();
    assert.equal(workspace.documentForUri(language.uri), workspace.document(first.documentId));
    assert.equal(workspace.documentForUri("project:a/b"), undefined);
    const second = workspace.createTextResource({ title: "Peer", key: key("peer"), text: "two", ...options });
    assert.equal(workspace.documentForUri(language.uri), undefined);
    workspace.setDocumentLanguage(second.documentId, null);
    assert.equal(workspace.documentForUri(language.uri)?.documentId, first.documentId);
    const view = workspace.createDocumentView(first.documentId);
    workspace.replaceText(first.documentId, "edited", {
        expectedRevision: "latest",
        origin: "host",
        history: "record"
    });
    assert.throws(() => workspace.release(first.documentId, { releaseLanguageUri: true }), /discard/);
    assert.equal(workspace.documentForUri(language.uri)?.documentId, first.documentId);
    workspace.release(first.documentId, { discard: true, releaseLanguageUri: true });
    assert.equal(workspace.documentForUri(language.uri), undefined);
    assert.equal(workspace.document(first.documentId).text(), "edited");
    workspace.setDocumentLanguage(second.documentId, language);
    assert.equal(workspace.documentForUri(language.uri)?.documentId, second.documentId);
    assert.deepEqual(events, ["replace"]);
    view.dispose();
    await Promise.resolve();
    assert.equal(workspace.documentForUri(language.uri)?.documentId, second.documentId);
    workspace.setDocumentLanguage(second.documentId, null);
    const replacement = workspace.createTextResource({ title: "Reopened", key: key("work"), text: "new", ...options });
    assert.equal(workspace.documentForUri(language.uri)?.documentId, replacement.documentId);
    workspace.replaceText(replacement.documentId, "fresh", {
        expectedRevision: "latest",
        origin: "host",
        history: "record"
    });
    await Promise.resolve();
    assert.deepEqual(events, ["replace", "released " + first.documentId, "after " + first.documentId]);
    stop();
});

test("edits, grouped history and batches publish immutable changes in previous coordinates", () => {
    const { workspace, documentId } = fixture(),
        changes: DocumentChange[] = [];
    const stop = workspace.onDocumentChange(documentId, (change) => changes.push(change));
    const base = workspace.document(documentId),
        edits = [
            { from: 0, to: 1, insert: "AA" },
            { from: 3, to: 3, insert: "!" }
        ];
    const write = (revision: number, batch: typeof edits) =>
        workspace.edit({
            documentId,
            expectedRevision: revision,
            origin: "host",
            source: "peer",
            edits: batch,
            kind: "replace",
            group: "batch"
        });
    workspace.batch(() => {
        write(0, edits);
        edits[0]!.insert = "XXX";
        write(1, [{ from: 1, to: 3, insert: "b" }]);
        assert.equal(changes.length, 0);
    });
    workspace.undo({ documentId, expectedRevision: 2, source: "undo-button" });
    workspace.redo({ documentId, expectedRevision: 3 });
    assert.deepEqual(
        changes.map((c) => [c.previousRevision, c.revision, c.source, c.kind]),
        [
            [0, 1, "peer", "replace"],
            [1, 2, "peer", "replace"],
            [2, 3, "undo-button", "undo"],
            [3, 4, undefined, "redo"]
        ]
    );
    assert.deepEqual(changes[0]!.edits, [
        { from: 0, to: 1, insert: "AA" },
        { from: 3, to: 3, insert: "!" }
    ]);
    let text = base.text();
    assert.deepEqual(
        changes.map((c) => {
            assert.equal(c.edits, c.edits);
            assert.ok(Object.isFrozen(c.edits) && c.edits.every(Object.isFrozen));
            return (text = applyTextEdits(text, c.edits));
        }),
        ["AAbc!", "Abc!", "abc", "Abc!"]
    );
    assert.equal(changes[3], workspace.document(documentId).change);
    stop();
});

test("forwarded transactions and history send the two distant changes and keep inserted text lazy", () => {
    const { workspace, documentId } = fixture(),
        body = "x".repeat(100_000),
        options = { expectedRevision: "latest", origin: "host", history: "reset" } as const;
    workspace.replaceText(documentId, body, options);
    const before = workspace.document(documentId);
    const result = workspace.transact(
        documentId,
        (tx) => {
            tx.edit([{ from: 0, to: 0, insert: "[" }]);
            tx.edit([{ from: tx.buffer.length, to: tx.buffer.length, insert: "]" }]);
        },
        { ...options, expectedRevision: before.revision, history: "record" }
    );
    assert.ok(result.status === "done");
    const forward = [
        { from: 0, to: 0, insert: "[" },
        { from: body.length, to: body.length, insert: "]" }
    ];
    const peer = workspace.createTextResource({
        title: "Peer",
        key: { scope: "fixture", resource: "peer", variant: "working" },
        text: body
    }).documentId;
    const replay = (expected: typeof forward) => {
        const current = workspace.document(documentId),
            reads = bufferReads(current.buffer).sliceUnits,
            edits = current.change!.edits;
        assert.ok(bufferReads(current.buffer).sliceUnits - reads < 32);
        assert.deepEqual(edits, expected);
        assert.ok(
            workspace.edit({
                documentId: peer,
                expectedRevision: workspace.document(peer).revision,
                origin: "host",
                edits
            }).status === "done"
        );
        assert.ok(current.buffer.equals(workspace.document(peer).buffer));
    };
    replay(forward);
    assert.ok(workspace.undo({ documentId, expectedRevision: result.value }).status === "done");
    replay([
        { from: 0, to: 1, insert: "" },
        { from: body.length + 1, to: body.length + 2, insert: "" }
    ]);
    assert.ok(workspace.redo({ documentId, expectedRevision: result.value + 1 }).status === "done");
    replay(forward);
    workspace.replaceText(documentId, "q".repeat(100_000), options);
    const current = workspace.document(documentId),
        reads = bufferReads(current.buffer).sliceUnits,
        [whole] = current.change!.edits;
    assert.equal(whole!.from, 0);
    assert.equal(bufferReads(current.buffer).sliceUnits, reads);
    assert.equal(whole!.insert.length, 100_000);
    assert.equal(bufferReads(current.buffer).sliceUnits - reads, 100_000);
    assert.equal(whole!.insert.length, 100_000);
    assert.equal(bufferReads(current.buffer).sliceUnits - reads, 100_000);
});

test("forwarded edits keep surrogate pairs and CRLF together in both coordinate spaces", () => {
    const { workspace, documentId } = fixture();
    const options = { expectedRevision: "latest", origin: "host", history: "record" } as const;
    workspace.replaceText(documentId, "a😀\r\nb", options);
    workspace.replaceText(documentId, "a😁\r\nb", options);
    assert.deepEqual(workspace.document(documentId).change!.edits, [{ from: 1, to: 3, insert: "😁" }]);
    workspace.replaceText(documentId, "a😁\nb", options);
    assert.deepEqual(workspace.document(documentId).change!.edits, [{ from: 3, to: 5, insert: "\n" }]);
    const before = workspace.document(documentId);
    // Two touching raw edits form one scalar in the result, and a separate insertion forms a CRLF.
    const result = workspace.edit({
        documentId,
        expectedRevision: before.revision,
        origin: "host",
        edits: [
            { from: 1, to: 2, insert: "\ud83e" },
            { from: 2, to: 3, insert: "\udd8a" },
            { from: 3, to: 3, insert: "\r" }
        ]
    });
    assert.ok(result.status === "done");
    const after = workspace.document(documentId),
        edits = after.change!.edits;
    assert.deepEqual(edits, [
        { from: 1, to: 3, insert: "🦊" },
        { from: 3, to: 4, insert: "\r\n" }
    ]);
    assert.equal(applyTextEdits(before.text(), edits), after.text());
    workspace.undo({ documentId, expectedRevision: after.revision });
    assert.equal(applyTextEdits(after.text(), workspace.document(documentId).change!.edits), before.text());
    const rows = "😀\r\n".repeat(400);
    workspace.replaceText(documentId, rows, options);
    const dense = Array.from({ length: 400 }, (_, i) => ({ from: 4 * i + 1, to: 4 * i + 3, insert: "\ude01" }));
    assert.ok(
        workspace.edit({
            documentId,
            expectedRevision: workspace.document(documentId).revision,
            origin: "host",
            edits: dense
        }).status === "done"
    );
    const changes = workspace.document(documentId).change!.edits;
    assert.equal(changes.length, dense.length);
    assert.ok(changes.every((edit, i) => edit.from === i * 4 && edit.to === i * 4 + 4 && edit.insert === "😁\n"));
});

test("a branching follow-up loop stops without discarding independent notifications or later edits", async () => {
    const errors: unknown[] = [];
    const workspace = new Workspace({
        onListenerError: (error) => {
            errors.push(error);
            throw new Error("reporter failed");
        }
    });
    const id = workspace.createTextResource({
        title: "Loop",
        key: { scope: "demo", resource: "loop", variant: "working" },
        text: ""
    }).documentId;
    const append = (source: string) =>
        workspace.edit({
            documentId: id,
            expectedRevision: workspace.document(id).revision,
            edits: [{ from: 0, to: 0, insert: "x" }],
            origin: "host",
            source
        });
    let writes = 0,
        independent = 0;
    workspace.onDocumentChange(id, (change, after) => {
        const echo = () => {
            if (++writes <= 512) append("echo");
        };
        if (change.source === "start") {
            after(echo);
            for (let i = 0; i < 300; i++)
                after(() => {
                    independent++;
                });
        } else if (change.source === "echo") {
            after(echo);
            after(echo);
        } else
            after(() => {
                independent++;
            });
    });
    append("start");
    await Promise.resolve();
    assert.equal(writes, 256);
    assert.equal(independent, 300);
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof RangeError);
    append("later");
    await Promise.resolve();
    assert.equal(independent, 301);
    assert.equal(errors.length, 1);
});

test("follow-up writes run after listeners in order and expire with their subscription", async () => {
    const { workspace, documentId } = fixture(),
        order: string[] = [];
    const append = (source: string, revision: number) =>
        workspace.edit({
            documentId,
            expectedRevision: revision,
            origin: "host",
            source,
            edits: [{ from: 0, to: 0, insert: source }]
        });
    const first = workspace.onDocumentChange(documentId, (change, after) => {
        order.push("first " + change.source);
        if (change.source === "start")
            after(() => {
                append("next", change.revision);
            });
    });
    const cancelled = workspace.onDocumentChange(documentId, (_change, after) =>
        after(() => {
            order.push("cancelled");
        })
    );
    const last = workspace.onDocumentChange(documentId, (change, after) => {
        order.push("last " + change.source);
        cancelled();
        detachPending();
        if (change.source === "start")
            after(() => {
                order.push("last follow-up");
            });
    });
    const detachPending = workspace.onDocumentChange(documentId, () => {
        order.push("retired listener");
    });
    assert.deepEqual(append("start", 0), { status: "done", value: 1 });
    assert.deepEqual(order, ["first start", "last start"]);
    await Promise.resolve();
    assert.deepEqual(order, ["first start", "last start", "first next", "last next", "last follow-up"]);
    assert.equal(workspace.document(documentId).revision, 2);
    first();
    last();
    assert.equal(workspace.metrics().subscriptions, 0);
});

test("foreign document and view ids cannot address local text", () => {
    const first = fixture();
    const second = fixture();
    const local = first.workspace.createDocumentView(first.documentId),
        foreign = second.workspace.createDocumentView(second.documentId);

    assert.notEqual(local.id, foreign.id);
    const before = first.workspace.document(local.documentId);
    assert.deepEqual(
        first.workspace.edit({
            documentId: foreign.documentId,
            expectedRevision: before.revision,
            origin: "human",
            edits: [{ from: 0, to: 0, insert: "wrong workspace" }]
        }),
        { status: "refused", reason: "missing-document" }
    );
    assert.equal(first.workspace.document(local.documentId), before);
    assert.equal(first.workspace.ownsDocumentView(local), true);
    assert.equal(first.workspace.ownsDocumentView(foreign), false);
    assert.equal(second.workspace.ownsDocumentView(foreign), true);
    local.dispose();
    foreign.dispose();
});

test("late agent edits cannot overwrite a newer human revision", () => {
    const { workspace, documentId } = fixture();
    workspace.edit({ documentId, expectedRevision: 0, origin: "human", edits: [{ from: 1, to: 2, insert: "B" }] });
    assert.deepEqual(
        workspace.edit({
            documentId,
            expectedRevision: 0,
            origin: "agent",
            edits: [{ from: 0, to: 3, insert: "old" }]
        }),
        { status: "stale" }
    );
    assert.equal(workspace.document(documentId).text(), "aBc");
});

test("snapshots are immutable, stable between changes and notify subscribers once", () => {
    const { workspace, documentId } = fixture();
    const before = workspace.getSnapshot();
    assert.equal(workspace.getSnapshot(), before);
    let calls = 0;
    const unsubscribe = workspace.subscribe(() => {
        calls++;
    });
    let observed = before;
    const stopDocument = workspace.observeDocument(documentId).subscribe(() => {
        observed = workspace.getSnapshot();
    });
    workspace.edit({ documentId, expectedRevision: 0, origin: "host", edits: [{ from: 0, to: 1, insert: "A" }] });
    assert.equal(calls, 1);
    assert.equal(observed, workspace.getSnapshot());
    assert.equal(observed.documents[0]?.text(), "Abc");
    assert.equal(before.documents[0]?.text(), "abc");
    assert.ok(Object.isFrozen(workspace.getSnapshot().documents));
    unsubscribe();
    stopDocument();
    workspace.edit({ documentId, expectedRevision: 1, origin: "host", edits: [{ from: 0, to: 1, insert: "B" }] });
    assert.equal(calls, 1);
});

test("scoped publication defers inventory traversal until the coarse snapshot is requested", (t) => {
    const workspace = new Workspace(),
        files = Array.from({ length: 1000 }, (_, i) =>
            workspace.createTextResource({
                title: "Document",
                key: { scope: "test", resource: String(i), variant: "working" },
                text: "before"
            })
        );
    const before = workspace.getSnapshot();
    let after = before,
        notifications = 0;
    const stop = workspace.subscribe(() => {
        notifications++;
    });
    // Count synchronous collection visits, not elapsed time on a shared machine.
    const visits = (work: () => void) => {
        const values = Map.prototype.values;
        let count = 0;
        Map.prototype.values = function () {
            const iterator = values.call(this),
                next = iterator.next.bind(iterator);
            iterator.next = (...args) => {
                const item = next(...args);
                if (!item.done) count++;
                return item;
            };
            return iterator;
        };
        try {
            work();
            return count;
        } finally {
            Map.prototype.values = values;
        }
    };
    try {
        let applied = false;
        const publication = visits(() => {
            applied =
                workspace.replaceText(files[0]!.documentId, "after", {
                    expectedRevision: 0,
                    origin: "human",
                    history: "record"
                }).status === "done";
        });
        const capture = visits(() => {
                after = workspace.getSnapshot();
            }),
            repeated = visits(() => {
                workspace.getSnapshot();
            });
        t.diagnostic(JSON.stringify({ publication, capture, repeated }));
        assert.equal(applied, true);
        assert.equal(notifications, 1);
        // Delivery visits one callback. It must not also traverse the resource inventory.
        assert.ok(publication <= 1, `Publication visited ${publication} collection values`);
        assert.ok(capture <= files.length);
        assert.equal(repeated, 0);
        assert.equal(after.resources.length, files.length);
        assert.equal(after.revision, before.revision + 1);
        assert.equal(after, workspace.getSnapshot());
        assert.equal(before.resources[0]!.dirty, false);
        assert.equal(after.resources[0]!.dirty, true);
        assert.equal(after.resources[1], before.resources[1]);
        for (const value of [after, after.resources, after.documents]) assert.ok(Object.isFrozen(value));
        workspace.release(files[0]!.documentId, { discard: true });
        assert.equal(notifications, 2);
        assert.equal(workspace.getSnapshot().resources.length, files.length - 1);
        assert.equal(after.resources.length, files.length);
        assert.equal(after.resources[0]!.state, "ready");
    } finally {
        stop();
    }
});

test("invalid edit batches leave the document untouched", () => {
    const { workspace, documentId } = fixture();
    assert.throws(
        () =>
            workspace.edit({
                documentId,
                expectedRevision: 0,
                origin: "host",
                edits: [
                    { from: 0, to: 2, insert: "x" },
                    { from: 1, to: 3, insert: "y" }
                ]
            }),
        /overlap/
    );
    for (const [edit, reason] of [
        [{ from: 0, to: 4, insert: "" }, /outside the document/],
        [{ from: 2, to: 1, insert: "" }, /end precedes/],
        [{ from: 0.5, to: 2, insert: "" }, /integer offsets/],
        [{ from: 0, to: 1 }, /insert as a string/]
    ] as const) {
        assert.throws(
            () => workspace.edit({ documentId, expectedRevision: 0, origin: "host", edits: [edit as TextEdit] }),
            reason
        );
    }
    assert.equal(workspace.document(documentId).revision, 0);
    assert.equal(applyTextEdits("a😀b", [{ from: 1, to: 3, insert: "z" }]), "azb");
});
