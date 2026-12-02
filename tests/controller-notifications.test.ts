import { disabledLanguageFeatures } from "./helpers/language-options.ts";
import { controllerEditor } from "./helpers/editor-state.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { attachFolding } from "../src/browser/folding-controller.ts";
import { attachEditorLanguage } from "../src/browser/index.ts";
import { clientFixture } from "./helpers/lsp-client.ts";

for (const kind of ["folding", "highlights"] as const)
    test(`${kind} commands reject listener reentry while internal revision refresh remains available`, async (t) => {
        const f = clientFixture(t);
        const {
            editor,
            view,
            dispose,
            timers: tasks
        } = controllerEditor(f.workspace, f.source.documentId, { focused: false });
        if (kind === "folding") {
            const before = f.workspace.document(view.documentId);
            f.workspace.edit({
                documentId: before.documentId,
                expectedRevision: before.revision,
                edits: [{ from: 0, to: 0, insert: "head\nbody\n" }],
                origin: "host"
            });
            view.folding.setRanges(view.folding.getSnapshot(), [{ id: "block", from: 0, to: 10 }]);
        }
        const controller =
            kind === "folding"
                ? attachFolding(editor, () => [])
                : attachEditorLanguage(editor, f.provider, { ...disabledLanguageFeatures, occurrences: {} })
                      .occurrences;
        const commands = [controller.refresh];
        if (kind === "folding")
            commands.push(() => {
                editor.commands.run("fold.collapse-all");
            });
        let attempted = false,
            rejected = 0,
            closed = 0;
        const unexpected: unknown[] = [];
        const stop = controller.subscribe(() => {
            if (controller.getSnapshot().status === "disposed") closed++;
            if (attempted) return;
            attempted = true;
            const stopNewSubscription = controller.subscribe(() => {});
            stopNewSubscription();
            controller.dispose();
            for (const command of commands)
                try {
                    command();
                } catch (error) {
                    if (error instanceof Error && /Reentrant mutation/.test(error.message)) rejected++;
                    else unexpected.push(error);
                }
        });
        try {
            controller.refresh();
            assert.equal(rejected, commands.length);
            assert.deepEqual(unexpected, []);
            const before = controller.getSnapshot();
            assert.notEqual(before.status, "disposed");
            f.edit();
            assert.notEqual(controller.getSnapshot(), before);
            assert.notEqual(controller.getSnapshot().status, "disposed");
            await Promise.resolve();
            assert.equal(controller.getSnapshot().status, "disposed");
        } finally {
            dispose();
            stop();
        }
        assert.equal(controller.getSnapshot().status, "disposed");
        assert.equal(closed, 1);
        assert.throws(() => controller.subscribe(() => {}), /disposed/);
        await Promise.resolve(); // The provider releases the document lease after observer delivery.
        assert.equal(tasks.size, 0);
        assert.equal(f.workspace.metrics().leases, 0);
    });

test("code actions publish a final disposed state on explicit and editor teardown", (t) => {
    const f = clientFixture(t);
    for (const closeEditor of [false, true]) {
        const pane = controllerEditor(f.workspace, f.source.documentId);
        const actions = attachEditorLanguage(pane.editor, f.provider, {
            ...disabledLanguageFeatures,
            codeActions: { control: false }
        }).codeActions;
        const observed: string[] = [];
        let subscriptionError: unknown;
        actions.subscribe(() => {
            observed.push(actions.getSnapshot().status);
            try {
                actions.subscribe(() => {});
            } catch (error) {
                subscriptionError = error;
            }
        });
        if (closeEditor) pane.dispose();
        else actions.dispose();
        assert.deepEqual(observed, ["disposed"]);
        assert.match(String(subscriptionError), /disposed/);
        if (!closeEditor) pane.dispose();
    }
});
