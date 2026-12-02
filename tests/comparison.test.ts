import { requireCapture } from "./fixtures/save-host.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { compareText } from "../src/core/comparison.ts";
import { TextBuffer, Workspace } from "../src/index.ts";
import { mapComparisonHunks } from "../src/core/comparison-presentation.ts";
import type { ComparisonController } from "../src/index.ts";
function fixture(suffix = "") {
    const workspace = new Workspace(),
        resource = workspace.createTextResource({
            title: "Working",
            key: { scope: "test", resource: "working", variant: "source" },
            text: "first\nworking\nlast\n" + suffix,
            serverVersion: "saved-1"
        });
    const reference = Object.freeze({
        text: TextBuffer.from("first\nbaseline\nlast\n" + suffix),
        version: "reference-1"
    });
    const comparison = compareText(workspace, resource.documentId, reference);
    const edit = (insert: string) =>
        workspace.edit({
            documentId: resource.documentId,
            expectedRevision: workspace.document(resource.documentId).revision,
            origin: "human",
            edits: [
                {
                    from: workspace.document(resource.documentId).buffer.length,
                    to: workspace.document(resource.documentId).buffer.length,
                    insert
                }
            ]
        });
    return { workspace, resource, reference, comparison, edit };
}
function ready(controller: ComparisonController) {
    let state = controller.getSnapshot();
    for (let i = 0; state.status === "running" && i < 10000; i++) state = controller.advance(512);
    assert.equal(state.status, "ready");
    return state;
}

test("a comparison of two documents follows reference edits and rejects an older reversion", () => {
    const workspace = new Workspace();
    const working = workspace.createTextResource({
        title: "Working",
        key: { scope: "test", resource: "work", variant: "text" },
        text: "a\nb\n"
    }).documentId;
    const reference = workspace.createTextResource({
        title: "Reference",
        key: { scope: "test", resource: "base", variant: "text" },
        text: "a\nc\n"
    }).documentId;
    const comparison = compareText(workspace, working, reference);
    assert.equal(ready(comparison).hunks.length, 1);
    const hunk = comparison.hunkAt(0)!;
    assert.throws(() => comparison.replaceBaseline("saved"), /followed reference/);
    workspace.edit({
        documentId: reference,
        expectedRevision: 0,
        origin: "host",
        edits: [{ from: 2, to: 3, insert: "b" }]
    });
    const next = ready(comparison);
    assert.equal(next.baseline?.text, workspace.document(reference).buffer);
    assert.equal(next.baseline.epoch, 1);
    assert.equal(next.hunks.length, 0);
    assert.equal(hunk.revert(), false);
    assert.equal(workspace.document(working).revision, 0);
    comparison.dispose();
    assert.deepEqual([workspace.metrics().leases, workspace.metrics().subscriptions], [0, 0]);
});

test("invalid comparison budgets preserve live work and the shared minimum can finish it", () => {
    const workspace = new Workspace(),
        prefix = "same\r\n".repeat(1000),
        reference = TextBuffer.from(prefix + "baseline\n");
    const resource = workspace.createTextResource({
        title: "Working",
        key: { scope: "test", resource: "budget", variant: "working" },
        text: prefix + "working\n"
    });
    const comparison = compareText(workspace, resource.documentId, { text: reference, version: "one" });
    let notifications = 0;
    const unsubscribe = comparison.subscribe(() => notifications++);
    const rejectInvalid = () => {
        const before = comparison.getSnapshot(),
            count = notifications;
        for (const budget of [-1, 0, 255, 256.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
            assert.throws(() => comparison.advance(budget), RangeError);
            assert.equal(comparison.getSnapshot(), before);
            assert.equal(notifications, count);
        }
    };
    rejectInvalid();
    let state = comparison.advance(256);
    assert.equal(state.status, "running");
    rejectInvalid();
    let calls = 1;
    while (state.status === "running" && calls++ < 1000) {
        const work = state.progress!.work;
        state = comparison.advance(256);
        assert.ok(state.progress!.work - work <= 1024, "one checkpoint may overshoot the requested work budget");
    }
    assert.equal(state.status, "ready");
    assert.equal(state.hunks.length, 1);
    rejectInvalid();
    assert.equal(comparison.hunkAt(0)!.revert(), true);
    assert.equal(workspace.document(resource.documentId).buffer.equals(reference), true);
    unsubscribe();
    comparison.dispose();
    assert.equal(workspace.metrics().leases, 0);
});

test("comparison hunk reversion is revision-guarded, undoable and shared across views", () => {
    const { workspace, resource, reference, comparison, edit } = fixture(),
        sibling = workspace.createDocumentView(resource.documentId);
    const state = ready(comparison);
    assert.equal(state.hunks.length, 1);
    const hunk = comparison.hunkAt(0)!;
    comparison.view.setSelection({ expectedRevision: 0, selection: { anchor: 2, head: 4 } });
    assert.equal(hunk.revert(), true);
    assert.equal(workspace.document(resource.documentId).buffer.equals(reference.text), true);
    assert.equal(sibling.getSnapshot().revision, 1);
    assert.equal(hunk.revert(), false);
    assert.equal(workspace.undo({ documentId: resource.documentId, expectedRevision: 1 }).status, "done");
    assert.deepEqual(comparison.view.getSnapshot().selection, {
        anchor: 2,
        head: 4,
        anchorAffinity: "after",
        headAffinity: "before"
    });
    ready(comparison);
    const stale = comparison.hunkAt(0)!;
    edit("later");
    assert.equal(stale.revert(), false);
    assert.equal(reference.text.slice(0, reference.text.length), "first\nbaseline\nlast\n");
    sibling.dispose();
    comparison.dispose();
    assert.equal(workspace.metrics().leases, 0);
});

test("running comparisons map retained review hunks through consecutive edits without enabling stale actions", () => {
    const f = fixture("common tail\n".repeat(64));
    try {
        const exact = ready(f.comparison),
            hunk = f.comparison.hunkAt(0)!,
            original = exact.hunks,
            originalJson = JSON.stringify(original);
        let before = f.workspace.document(f.resource.documentId),
            prior = original;
        for (const edit of [
            { from: 0, to: 0, insert: "prefix\n" },
            { from: 14, to: 14, insert: "x" },
            { from: 2, to: 7, insert: "\n" }
        ]) {
            f.workspace.edit({
                documentId: before.documentId,
                expectedRevision: before.revision,
                origin: "host",
                edits: [edit]
            });
            const running = f.comparison.getSnapshot(),
                after = f.workspace.document(before.documentId),
                map = after.change!.mapping;
            assert.equal(running.status, "running");
            assert.equal(running.hunks.length, 1);
            const from = map.map(prior[0]!.working.from, "before").offset,
                to = map.map(prior[0]!.working.to, "after").offset;
            assert.deepEqual(running.hunks[0]!.working, {
                from,
                to,
                lineFrom: after.buffer.lineAt(from),
                lineTo: from === to ? after.buffer.lineAt(from) : after.buffer.lineAt(to - 1) + 1
            });
            assert.equal(running.hunks[0]!.baseline, original[0]!.baseline);
            assert.equal(hunk.revert(), false);
            assert.equal(f.comparison.hunkAt(0), undefined);
            assert.ok(Object.isFrozen(running.hunks));
            assert.ok(Object.isFrozen(running.hunks[0]!.working));
            prior = running.hunks;
            before = after;
        }
        const progress = f.comparison.advance(256);
        assert.equal(progress.status, "running");
        assert.equal(progress.hunks, prior);
        assert.equal(JSON.stringify(original), originalJson);
        const final = ready(f.comparison);
        assert.notEqual(final.hunks, prior);
        f.comparison.replaceBaseline({ text: "replacement\n", version: "other" });
        assert.deepEqual(
            f.comparison.getSnapshot().hunks,
            [],
            "old-baseline differences must never decorate a replacement reference"
        );
    } finally {
        f.comparison.dispose();
        assert.equal(f.workspace.metrics().subscriptions, 0);
    }
});

test("provisional hunk mapping preserves row coordinates and merges collapsed change boundaries", () => {
    const before = TextBuffer.from("a\nb\nc\nd\ne\n"),
        base = (from: number, to: number) =>
            Object.freeze({ from, to, lineFrom: before.lineAt(from), lineTo: before.lineAt(to - 1) + 1 });
    const hunks = Object.freeze(
        [0, 4, 8].map((at) =>
            Object.freeze({ baseline: base(at, at + 1), working: base(at, at + 1), whitespaceOnly: true })
        )
    );
    for (const edits of [
        [{ from: 1, to: 1, insert: "\n" }],
        [{ from: 0, to: 1, insert: "\n" }],
        [{ from: 4, to: 8, insert: "" }],
        [{ from: 0, to: before.length, insert: "" }],
        [
            { from: 1, to: 2, insert: "" },
            { from: 3, to: 4, insert: "" }
        ]
    ]) {
        const change = before.apply(edits),
            mapped = mapComparisonHunks(before, before, change.buffer, change.mapping, hunks);
        let end = -1,
            lastLine = -1;
        for (const h of mapped) {
            assert.ok(h.working.from > end);
            end = h.working.to;
            assert.ok(h.working.lineFrom >= lastLine);
            lastLine = Math.max(h.working.lineFrom + 1, h.working.lineTo);
            assert.equal(h.working.lineFrom, change.buffer.lineAt(h.working.from));
            assert.equal(
                h.working.lineTo,
                change.buffer.lineAt(h.working.from === h.working.to ? h.working.to : h.working.to - 1) +
                    (h.working.from === h.working.to ? 0 : 1)
            );
        }
        if (edits[0]!.to === before.length) {
            assert.equal(mapped.length, 1);
            assert.equal(mapped[0]!.baseline.from, 0);
            assert.equal(mapped[0]!.baseline.to, 9);
        }
        if (edits.length === 2) {
            assert.equal(mapped.length, 2);
            assert.equal(mapped[0]!.working.from, 0);
            assert.equal(mapped[0]!.working.to, 3);
        }
    }
    const deletionPoint = Object.freeze({
        baseline: base(4, 5),
        working: Object.freeze({ from: 4, to: 4, lineFrom: 2, lineTo: 2 }),
        whitespaceOnly: false
    });
    const joined = before.apply([{ from: 1, to: 4, insert: "" }]);
    const result = mapComparisonHunks(
        before,
        before,
        joined.buffer,
        joined.mapping,
        Object.freeze([hunks[0]!, deletionPoint])
    );
    assert.deepEqual(
        result[0]!.working,
        { from: 0, to: 1, lineFrom: 0, lineTo: 1 },
        "a merged deletion marker must retain the preceding nonempty row"
    );
    for (let from = 0; from <= before.length; from++)
        for (let to = from; to <= before.length; to++)
            for (const insert of ["", "\n", "x\r\ny"]) {
                const change = before.apply([{ from, to, insert }]);
                for (const ranges of [
                    hunks,
                    Object.freeze([hunks[0]!, deletionPoint, hunks[2]!]),
                    Object.freeze(
                        hunks.map((h) =>
                            Object.freeze({
                                ...h,
                                baseline: Object.freeze({
                                    ...h.baseline,
                                    to: h.baseline.from,
                                    lineTo: h.baseline.lineFrom
                                })
                            })
                        )
                    )
                ]) {
                    const projected = mapComparisonHunks(before, before, change.buffer, change.mapping, ranges);
                    for (const h of projected)
                        for (const [buffer, r] of [
                            [before, h.baseline],
                            [change.buffer, h.working]
                        ] as const) {
                            const context = JSON.stringify({
                                from,
                                to,
                                insert,
                                r,
                                side: buffer === before ? "baseline" : "working"
                            });
                            assert.equal(r.lineFrom, buffer.lineAt(r.from), context);
                            assert.equal(r.lineTo, r.from === r.to ? r.lineFrom : buffer.lineAt(r.to - 1) + 1, context);
                        }
                }
            }
});

test("unrelated edits leave the comparison snapshot intact and permissions govern reversion", () => {
    class ObservedWorkspace extends Workspace {
        reads = 0;
        override document(...args: Parameters<Workspace["document"]>) {
            this.reads++;
            return super.document(...args);
        }
    }
    const workspace = new ObservedWorkspace(),
        source = workspace.createTextResource({
            title: "Own",
            key: { scope: "review", resource: "own", variant: "source" },
            text: "working"
        });
    const other = workspace.createTextResource({
        title: "Other",
        key: { scope: "review", resource: "other", variant: "source" },
        text: "other"
    }).documentId;
    const controller = compareText(workspace, source.documentId, { text: "base", version: "one" });
    try {
        const captured = ready(controller),
            hunk = controller.hunkAt(0)!;
        workspace.reads = 0;
        workspace.edit({
            documentId: other,
            expectedRevision: 0,
            origin: "host",
            edits: [{ from: 0, to: 0, insert: "x" }]
        });
        assert.equal(workspace.reads, 0);
        assert.equal(controller.getSnapshot(), captured);
        workspace.setCapabilities(source.documentId, { edit: [], save: true });
        assert.equal(hunk.revert(), false);
    } finally {
        controller.dispose();
        assert.equal(workspace.metrics().subscriptions, 0);
    }
});

test("installing a new baseline preserves later typing, saved identity, history and explicit versions", () => {
    const { workspace, resource, comparison, edit } = fixture();
    edit("before capture\n");
    const captured = workspace.document(resource.documentId).buffer,
        history = workspace.observeHistory(resource.documentId).getSnapshot();
    edit("after capture\n");
    const working = workspace.document(resource.documentId),
        view = comparison.view;
    assert.equal(comparison.replaceBaseline({ text: captured, version: "reviewed-2" }), true);
    assert.equal(comparison.getSnapshot().baseline!.text, captured);
    assert.equal(comparison.getSnapshot().baseline!.version, "reviewed-2");
    assert.equal(workspace.document(resource.documentId), working);
    assert.equal(comparison.view, view);
    assert.equal(resource.metadata.getSnapshot().serverVersion, "saved-1");
    assert.equal(resource.metadata.getSnapshot().dirty, true);
    assert.equal(workspace.observeHistory(resource.documentId).getSnapshot().undoDepth, history.undoDepth + 1);
    edit("during refresh\n");
    const later = workspace.document(resource.documentId);
    assert.equal(
        comparison.replaceBaseline({ text: TextBuffer.from("new reference\r\n"), version: "reference-3" }),
        true
    );
    assert.equal(workspace.document(resource.documentId), later);
    assert.equal(ready(comparison).hunks.length > 0, true);
    comparison.dispose();
    assert.equal(workspace.metrics().leases, 0);
});

test("supplied views remain owned by the host and buffer resources retain their identity", () => {
    const { workspace, resource, reference, comparison } = fixture();
    comparison.dispose();
    const view = workspace.createDocumentView(resource.documentId),
        controller = compareText(workspace, resource.documentId, reference, { view });
    controller.dispose();
    assert.equal(workspace.ownsDocumentView(view), true);
    view.dispose();
    const buffer = TextBuffer.from("a\r\nb\n").replace(1, 1, "\t"),
        display = workspace.createTextResource({
            title: "Reference",
            key: { scope: "test", resource: "reference", variant: "display" },
            text: buffer,
            serverVersion: "v1",
            capabilities: { edit: [], save: false }
        });
    assert.equal(workspace.document(display.documentId).buffer, buffer);
    for (const origin of ["human", "agent", "host"] as const)
        assert.notEqual(
            workspace.edit({
                documentId: display.documentId,
                expectedRevision: 0,
                origin,
                edits: [{ from: 0, to: 0, insert: "bad" }]
            }).status,
            "done"
        );
    workspace.release(display.documentId);
    assert.equal(workspace.metrics().leases, 0);
});

test("disposal cancels long-line work without retaining workspace ownership", () => {
    const { workspace, resource, comparison } = fixture();
    workspace.edit({
        documentId: resource.documentId,
        expectedRevision: 0,
        origin: "human",
        edits: [{ from: 0, to: 0, insert: "x".repeat(100000) }]
    });
    assert.equal(comparison.advance(512).status, "running");
    comparison.dispose();
    assert.equal(workspace.metrics().leases, 0);
    assert.equal(workspace.metrics().subscriptions, 0);
    assert.equal(comparison.advance().status, "disposed");
    assert.equal(comparison.getSnapshot().working, null);
});

test("saving a captured revision changes the saved version independently of reference acceptance", () => {
    const { workspace, resource, comparison, edit } = fixture();
    edit("captured\n");
    const buffer = workspace.document(resource.documentId).buffer,
        save = requireCapture(workspace.captureSave(resource.documentId));
    edit("later\n");
    save.settle({ kind: "saved", serverVersion: "saved-2" });
    assert.equal(comparison.getSnapshot().baseline!.version, "reference-1");
    assert.equal(comparison.replaceBaseline({ text: buffer, version: "reference-2" }), true);
    assert.equal(resource.metadata.getSnapshot().serverVersion, "saved-2");
    assert.equal(resource.metadata.getSnapshot().dirty, true);
    const revision = workspace.document(resource.documentId).revision;
    assert.equal(workspace.undo({ documentId: resource.documentId, expectedRevision: revision }).status, "done");
    assert.equal(resource.metadata.getSnapshot().dirty, false);
    assert.equal(comparison.getSnapshot().baseline!.version, "reference-2");
    comparison.dispose();
});

test("notification commands reject reentrancy and a disposed supplied view expires cooperative work", () => {
    const { workspace, resource, reference, comparison } = fixture();
    let refusal: unknown;
    const unsubscribe = comparison.subscribe(() => {
        try {
            comparison.replaceBaseline(reference);
        } catch (error) {
            refusal = error;
        }
    });
    ready(comparison);
    assert.match(String(refusal), /Reentrant/);
    unsubscribe();
    comparison.dispose();
    const view = workspace.createDocumentView(resource.documentId),
        controller = compareText(workspace, resource.documentId, reference, { view });
    view.dispose();
    assert.equal(controller.advance().status, "expired");
    assert.equal(controller.getSnapshot().baseline, null);
    controller.dispose();
    assert.equal(workspace.metrics().leases, 0);
});

test("a saved comparison follows each acknowledgement when only the canonical text changes", async () => {
    const { workspace, resource, comparison, edit } = fixture();
    comparison.replaceBaseline("saved");
    edit(" local");
    const tickets = Array.from({ length: 3 }, () => requireCapture(workspace.captureSave(resource.documentId)));
    for (const [index, ticket] of tickets.entries()) {
        const canonical = "canonical " + index;
        await ticket.settle({ kind: "saved", serverVersion: "saved-1", canonical, applyCanonical: false });
        assert.equal(comparison.getSnapshot().baseline!.text.text(), canonical);
    }
    comparison.dispose();
});
