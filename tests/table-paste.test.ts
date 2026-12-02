import test from "node:test";
import assert from "node:assert/strict";
import { Workspace } from "../src/index.ts";
import { editorClock, editorDouble } from "./helpers/editor-state.ts";
import { HostTablePaste } from "../examples/shared/table-paste.ts";
import { captureInsertion } from "../src/browser/captured-insertion.ts";

function fixture() {
    const workspace = new Workspace(),
        source = workspace.createTextResource({
            title: "Source",
            key: { scope: "table", resource: "source", variant: "working" },
            text: "abc\r\nxyz"
        });
    const view = workspace.createDocumentView(source.documentId),
        peer = workspace.createDocumentView(source.documentId);
    const { timers, window } = editorClock();
    let composing = false;
    const owner = { defaultView: window, activeElement: null };
    const editor = editorDouble({
        workspace,
        view,
        signal: new AbortController().signal,
        element: { ownerDocument: owner } as unknown as HTMLDivElement,
        registerPasteHandler: () => () => {},
        captureInsertion: () =>
            captureInsertion(
                editor,
                () => !composing,
                (plan, revision) =>
                    workspace.edit({
                        documentId: source.documentId,
                        expectedRevision: revision,
                        edits: plan.edits,
                        selectionSet: plan.selectionSet,
                        origin: "human",
                        view,
                        kind: "paste"
                    }).status === "done",
                () => {}
            ),
        focus: () => {
            throw new Error("Table paste must not focus a later editor.");
        }
    });
    const tools = new HostTablePaste(),
        detach = tools.attach("primary", editor);
    tools.setEnabled(true);
    const text = () => {
        const b = workspace.document(source.documentId).buffer;
        return b.slice(0, b.length);
    };
    const paste = (plain: string) => tools.insertTable("primary", plain);
    const turn = () => {
        const entry = timers.entries().next().value;
        if (entry) {
            timers.delete(entry[0]);
            entry[1].run();
        }
    };
    const drain = () => {
        let steps = 0;
        while (timers.size) {
            turn();
            if (++steps > 1000) throw new Error("Conversion did not finish.");
        }
    };
    return {
        workspace,
        source,
        view,
        peer,
        tools,
        paste,
        drain,
        turn,
        timers,
        text,
        detach,
        setComposing: (value: boolean) => {
            composing = value;
        },
        finish: () => {
            detach();
            view.dispose();
            peer.dispose();
            workspace.release(source.documentId, { discard: true });
            assert.equal(timers.size, 0);
            assert.deepEqual(
                {
                    views: workspace.metrics().views,
                    leases: workspace.metrics().leases,
                    subscriptions: workspace.metrics().subscriptions
                },
                { views: 0, leases: 0, subscriptions: 0 }
            );
        }
    };
}
test("captured table paste replaces every range in one shared undo transaction without taking focus", () => {
    const f = fixture();
    try {
        f.view.setSelections({
            expectedRevision: 0,
            ranges: [
                { anchor: 1, head: 0 },
                { anchor: 8, head: 7 }
            ],
            primary: 1
        });
        const selected = f.view.getSnapshot().selectionSet,
            leases = f.workspace.metrics().leases;
        f.paste('A\tB\r\n1\t"2"');
        assert.equal(f.text(), "abc\r\nxyz");
        assert.equal(f.workspace.metrics().leases, leases + 1);
        f.drain();
        assert.equal(f.tools.state.getSnapshot().status, "applied");
        assert.equal(f.text(), '"A","B"\r\n"1","2"bc\r\nxy"A","B"\r\n"1","2"');
        assert.equal(f.workspace.observeHistory(f.source.documentId).getSnapshot().undoDepth, 1);
        assert.equal(f.view.getSnapshot().selectionSet.ranges.length, 2);
        assert.equal(f.workspace.metrics().leases, leases);
        assert.equal(f.workspace.metrics().subscriptions, 0);
        f.workspace.undo({ documentId: f.source.documentId, expectedRevision: 1 });
        assert.equal(f.text(), "abc\r\nxyz");
        assert.deepEqual(f.view.getSnapshot().selectionSet, selected);
        f.workspace.redo({ documentId: f.source.documentId, expectedRevision: 2 });
        assert.equal(f.view.getSnapshot().selectionSet.ranges.length, 2);
    } finally {
        f.finish();
    }
});
test("revoking edit permission cancels a pending conversion even after permission returns", async () => {
    const f = fixture();
    try {
        f.paste("x".repeat(20000) + "\tend");
        f.turn();
        assert.equal(f.tools.state.getSnapshot().status, "converting");
        const original = f.source.metadata.getSnapshot().capabilities;
        f.workspace.setCapabilities(f.source.documentId, { edit: ["host"], save: true });
        f.workspace.setCapabilities(f.source.documentId, original);
        await Promise.resolve();
        f.drain();
        assert.equal(f.text(), "abc\r\nxyz");
        assert.equal(f.tools.state.getSnapshot().status, "cancelled");
        assert.equal(f.workspace.observeHistory(f.source.documentId).getSnapshot().undoDepth, 0);
        f.paste("fresh\tvalue");
        f.drain();
        assert.equal(f.tools.state.getSnapshot().status, "applied");
    } finally {
        f.finish();
    }
});

test("edits, away-and-back selections, new paste, fold changes and detach expire captured targets", async () => {
    for (const kind of ["edit", "selection", "fold", "detach"] as const) {
        const f = fixture();
        try {
            f.paste("old\tvalue");
            if (kind === "edit")
                f.workspace.edit({
                    documentId: f.source.documentId,
                    expectedRevision: 0,
                    origin: "host",
                    edits: [{ from: 8, to: 8, insert: "!" }]
                });
            if (kind === "selection") {
                f.view.setSelection({ expectedRevision: 0, selection: { anchor: 1, head: 1 } });
                f.view.setSelection({ expectedRevision: 0, selection: { anchor: 0, head: 0 } });
            }
            if (kind === "fold")
                f.view.folding.setRanges(f.view.folding.getSnapshot(), [
                    { id: "body", from: 0, to: 8, collapsed: true }
                ]);
            if (kind === "detach") f.detach();
            await Promise.resolve();
            f.drain();
            assert.equal(f.text(), kind === "edit" ? "abc\r\nxyz!" : "abc\r\nxyz");
            assert.equal(f.tools.state.getSnapshot().status, "cancelled");
        } finally {
            f.finish();
        }
    }
    const f = fixture();
    try {
        f.paste("old\tvalue");
        f.paste("new\tvalue");
        await Promise.resolve();
        f.drain();
        assert.equal(f.text(), '"new","value"abc\r\nxyz');
    } finally {
        f.finish();
    }
});
test("invalid/empty tables, composition and explicit cancellation preserve text and history", () => {
    const f = fixture();
    try {
        f.paste("a\tb\nc");
        f.drain();
        assert.equal(f.tools.state.getSnapshot().status, "failed");
        assert.equal(f.text(), "abc\r\nxyz");
        f.paste("");
        f.drain();
        assert.equal(f.text(), "abc\r\nxyz");
        assert.equal(f.workspace.observeHistory(f.source.documentId).getSnapshot().undoDepth, 0);
        f.setComposing(true);
        f.paste("a\tb");
        f.drain();
        assert.equal(f.tools.state.getSnapshot().status, "failed");
        f.setComposing(false);
        f.paste("a\tb");
        f.tools.cancel();
        f.drain();
        assert.equal(f.text(), "abc\r\nxyz");
    } finally {
        f.finish();
    }
});

test("aggregate multi-range expansion is refused before publishing any source or selection change", () => {
    const f = fixture();
    try {
        f.view.setSelections({
            expectedRevision: 0,
            ranges: Array.from({ length: 9 }, (_, head) => ({ anchor: head, head })),
            primary: 3
        });
        const selections = f.view.getSnapshot().selectionSet;
        f.paste("x".repeat(500_000));
        f.drain();
        assert.equal(f.tools.state.getSnapshot().status, "failed");
        assert.match(f.tools.state.getSnapshot().message, /aggregate/);
        assert.equal(f.text(), "abc\r\nxyz");
        assert.equal(f.view.getSnapshot().selectionSet, selections);
        assert.equal(f.workspace.observeHistory(f.source.documentId).getSnapshot().undoDepth, 0);
    } finally {
        f.finish();
    }
});
