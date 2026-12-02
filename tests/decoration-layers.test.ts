import assert from "node:assert/strict";
import test from "node:test";
import { Workspace } from "../src/index.ts";
import { createDecorationLayers } from "../src/browser/decoration-layers.ts";

test("a failing decoration provider leaves the other layers and the last valid ranges visible", () => {
    const errors: unknown[] = [];
    const workspace = new Workspace({
        onListenerError: (error) => {
            errors.push(error);
            throw error;
        }
    });
    const id = workspace.createTextResource({
        title: "Layers",
        key: { scope: "test", resource: "layers", variant: "text" },
        text: "abc"
    }).documentId;
    const layers = createDecorationLayers(
        () => workspace.document(id),
        () => {},
        () => true,
        workspace.createNotificationScope()
    );
    const line = { documentId: id, revision: 0, line: 0, lineStart: 0, from: 0, to: 3, text: "abc" };
    const range = { from: 0, to: 1, className: "token keyword" };
    const marks = layers.handle.add({ order: 2 });
    marks.set(0, [range]);
    assert.throws(() => marks.set(0, [{ ...range, className: "token.keyword" }]), /decoration class/);
    assert.throws(() => marks.set(0, [{ ...range, before: ".icon" }]), /decoration class/);
    const failure = new Error("Row callback");
    const broken = () => {
        throw failure;
    };
    layers.handle.addProvider({ order: 0, provide: broken, lineClass: broken });
    layers.handle.addProvider({ order: 1, lineClass: () => "active" });
    assert.deepEqual(layers.present(line), [range]);
    assert.equal(layers.lineClasses(line), "active");
    assert.deepEqual(errors, [failure, failure]);
});

test("point labels at replacement boundaries survive clipping and later edits", () => {
    const workspace = new Workspace();
    const id = workspace.createTextResource({
        title: "Labels",
        key: { scope: "test", resource: "labels", variant: "text" },
        text: "0123456789".repeat(4)
    }).documentId;
    const layers = createDecorationLayers(
        () => workspace.document(id),
        () => {},
        () => true
    );
    workspace.onDocumentChange(id, (change) => {
        layers.advance(change);
    });
    const labels = layers.handle.add({ order: 1 });
    const points = [2, 4, 6, 8, 11].map((from) => ({ from, to: from, className: "note", afterLine: String(from) }));
    assert.ok(labels.set(0, points));
    function check(expected: [string, number][]) {
        const { revision, buffer } = workspace.document(id),
            to = buffer.length;
        // The ending fragment also paints the labels whose anchors are offscreen to its left.
        for (const from of [0, 20]) {
            const fragment = {
                documentId: id,
                revision,
                line: 0,
                lineStart: 0,
                from,
                to,
                text: buffer.slice(from, to)
            };
            assert.deepEqual(
                layers.present(fragment, false, true).map((r) => [r.afterLine, r.from]),
                expected
            );
        }
    }
    assert.ok(
        workspace.edit({
            documentId: id,
            expectedRevision: 0,
            origin: "human",
            edits: [{ from: 2, to: 8, insert: "XY" }]
        }).status === "done"
    );
    check([
        ["2", 4],
        ["8", 4],
        ["11", 7]
    ]);
    // This batch rebuilds the index. It deletes one more point while inserting at the surviving boundary.
    const edits = [
        { from: 4, to: 4, insert: "!" },
        { from: 6, to: 8, insert: "" },
        ...[10, 12, 14, 16].map((from) => ({ from, to: from, insert: "." }))
    ];
    assert.ok(workspace.edit({ documentId: id, expectedRevision: 1, origin: "human", edits }).status === "done");
    check([
        ["2", 5],
        ["8", 5]
    ]);
});
