import { disabledLanguageFeatures } from "./helpers/language-options.ts";
import { controllerEditor } from "./helpers/editor-state.ts";
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { attachEditorLanguage } from "../src/browser/index.ts";
import type { HoverDiagnostics } from "../src/browser/index.ts";
import { latch } from "./helpers/latch.ts";
import { clientFixture, deadlineClock, settled } from "./helpers/lsp-client.ts";

async function fixture(
    t: TestContext,
    text: string,
    diagnostics?: HoverDiagnostics,
    options?: Parameters<typeof clientFixture>[3]
) {
    const f = clientFixture(t, undefined, undefined, options),
        { workspace, provider } = f,
        documentId = f.source.documentId;
    workspace.edit({
        documentId,
        expectedRevision: f.document().revision,
        origin: "human",
        edits: [{ from: 0, to: f.document().buffer.length, insert: text }]
    });
    const {
        editor,
        view,
        lifetime: mount,
        timers,
        dispose
    } = controllerEditor(workspace, documentId, {
        focused: false,
        focus() {
            throw new Error("Hover moved focus.");
        }
    });
    const language = attachEditorLanguage(editor, provider, {
        ...disabledLanguageFeatures,
        hover: { control: false, ...(diagnostics && { diagnostics }) }
    });
    await provider.connect();
    await settled();
    const hover = language.hover,
        leases = workspace.metrics().leases;
    const request = (offset: number, mode?: "refresh" | "reuse") =>
        hover.request({ revision: f.document().revision, offset }, mode);
    function hold() {
        const entered = latch<void>(),
            answer = latch<unknown>();
        f.peer.onRequest("textDocument/hover", () => {
            entered.resolve();
            return answer.promise;
        });
        return { entered: entered.promise, reply: answer.resolve };
    }
    const finish = async () => {
        language.dispose();
        dispose();
        await settled();
        assert.equal(timers.size, 0);
        assert.equal(workspace.metrics().leases, 0);
        assert.equal(provider.metrics().scopes, 0);
    };
    return { ...f, hover, request, hold, view, mount, timers, leases, finish };
}
test("hover releases the read lease after a reply with no range and expires on disconnect", async (t) => {
    const f = await fixture(t, "const value"),
        before = f.document();
    try {
        const wire = f.hold();
        const reading = f.request(2);
        await wire.entered;
        const reused = f.request(2, "reuse");
        wire.reply({ contents: { kind: "plaintext", value: "<img> literal" } });
        const result = await reading;
        assert.deepEqual(result, { status: "done", value: f.hover.getSnapshot() });
        assert.equal(await reused, result);
        assert.equal(f.sent("textDocument/hover").length, 1);
        assert.equal(f.hover.getSnapshot().status, "ready");
        assert.equal(f.hover.getSnapshot().range, null);
        assert.equal(f.hover.getSnapshot().text, "<img> literal");
        assert.equal(f.workspace.metrics().leases, f.leases);
        f.provider.disconnect();
        await settled();
        assert.equal(f.hover.getSnapshot().status, "expired");
        assert.equal(f.document(), before);
    } finally {
        await f.finish();
    }
});
test("deferred hover invalidation preserves a newer request after editing and releases obsolete leases", async (t) => {
    let revision = -1;
    const word = { from: 0, to: 3, message: "Word" };
    const point = { from: 1, to: 1, message: "Point" };
    const ending = { from: 0, to: 1, message: "Previous" };
    const f = await fixture(t, "const café", {
        getSnapshot: () => ({
            diagnosticRevision: revision,
            diagnosticsPending: true,
            diagnostics: [ending, word, point]
        }),
        subscribe: () => () => {}
    });
    revision = f.document().revision;
    try {
        const first = f.hold();
        const obsolete = f.request(1);
        await first.entered;
        const shown = f.hover.getSnapshot();
        assert.deepEqual(shown.diagnostics, [word, point]);
        assert.equal(shown.text, "Word\n\nPoint\n\nAwaiting recheck.");
        assert.ok(Object.isFrozen(shown.diagnostics) && shown.diagnostics.every(Object.isFrozen));
        point.message = "Rechecked";
        assert.equal(shown.diagnostics[1]!.message, "Point");
        f.edit();
        const second = f.hold();
        const current = f.request(2);
        await second.entered;
        assert.deepEqual(await obsolete, { status: "stale" });
        assert.equal(f.workspace.metrics().leases, f.leases + 1);
        assert.equal(f.sent("$/cancelRequest").length, 1);
        first.reply({ contents: "obsolete" });
        await settled();
        assert.equal(f.hover.getSnapshot().status, "pending");
        assert.deepEqual(f.hover.getSnapshot().diagnostics, []);
        second.reply({ contents: "current" });
        assert.deepEqual(await current, { status: "done", value: f.hover.getSnapshot() });
        assert.equal(f.hover.getSnapshot().text, "current");
        assert.deepEqual(f.hover.getSnapshot().diagnostics, []);
        const selection = f.hold();
        f.request(2);
        await selection.entered;
        f.view.setSelection({ expectedRevision: f.document().revision, selection: { anchor: 8, head: 8 } });
        await settled();
        assert.equal(f.hover.getSnapshot().status, "expired");
        assert.equal(f.workspace.metrics().leases, f.leases);
        selection.reply({ contents: "wrong selection" });
        const pending = f.hold();
        f.request(8);
        await pending.entered;
        f.mount.abort();
        await settled();
        assert.equal(f.hover.getSnapshot().status, "disposed");
        assert.equal(f.sent("$/cancelRequest").length, 3);
        pending.reply({ contents: "old editor" });
        await settled();
    } finally {
        await f.finish();
    }
});

test("a hover deadline releases its capture and cancels the held provider request", async (t) => {
    const clock = deadlineClock(60_000);
    const f = await fixture(t, "const value", undefined, clock.options);
    try {
        const held = f.hold();
        const reading = f.request(2);
        await held.entered;
        assert.equal(f.timers.size, 0, "Hover installed its own browser deadline");
        clock.expire();
        const result = await reading;
        assert.equal(result.status, "failed");
        assert.match(String(result.error), /timed out/);
        assert.equal(f.hover.getSnapshot().status, "failed");
        assert.equal(f.workspace.metrics().leases, f.leases);
        assert.equal(f.sent("$/cancelRequest").length, 1);
        held.reply({ contents: "Too late" });
        await settled();
        assert.equal(f.hover.getSnapshot().status, "failed");
    } finally {
        await f.finish();
    }
});
test("folding cancels a held hover and reveals the range on selection", async (t) => {
    const f = await fixture(t, "const alpha\r\nconst beta\r\nend");
    try {
        const folds = f.view.folding,
            doc = f.document(),
            offset = doc.buffer.offsetAt(1) + 2;
        folds.setRanges(folds.getSnapshot(), [{ id: "body", from: 0, to: doc.buffer.offsetAt(2) }]);
        const first = f.hold();
        f.request(2);
        await first.entered;
        folds.setCollapsed(folds.getSnapshot(), "body", true);
        await settled();
        assert.equal(f.hover.getSnapshot().status, "expired");
        assert.equal(f.workspace.metrics().leases, f.leases);
        assert.equal(f.sent("$/cancelRequest").length, 1);
        assert.deepEqual(await f.request(offset), { status: "refused", reason: "unavailable-position" });
        f.view.setSelection({ expectedRevision: doc.revision, selection: { anchor: offset, head: offset } });
        assert.equal(folds.getSnapshot().regions[0]!.collapsed, false);
        const second = f.hold();
        const reading = f.request(offset);
        await second.entered;
        first.reply({ contents: "folded" });
        await settled();
        assert.equal(f.hover.getSnapshot().status, "pending");
        second.reply({ contents: "revealed" });
        const result = await reading;
        assert.equal(result.status, "done");
        assert.equal(result.value.text, "revealed");
        f.peer.onRequest("textDocument/hover", () => null);
        const empty = await f.request(offset);
        assert.equal(empty.status, "done");
        assert.equal(empty.value.status, "empty");
    } finally {
        await f.finish();
    }
});
