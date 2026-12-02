import { test, expect } from "./fixtures.ts";
import { fixtureModules } from "../helpers/fixture-modules.ts";

const serveModules = fixtureModules({
    core: "src/index.ts",
    browser: "src/browser/text-editor.ts",
    captures: "src/browser/captured-view.ts",
    readiness: "tests/fixtures/readiness.ts",
    rows: "src/core/comparison-rows.ts"
});

test("owner activity retains immutable captures without collecting metrics and follows pending work", async ({
    page
}, testInfo) => {
    await serveModules(page, "/owner-activity/");
    await page.goto("/viewport/");
    const result = await page.evaluate(async () => {
        const path = "/owner-activity/";
        const { Workspace } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        const { mountEditor } = (await import(
            path + "browser.js"
        )) as typeof import("../../src/browser/text-editor.ts");
        const { isEditorIdle } = (await import(
            path + "captures.js"
        )) as typeof import("../../src/browser/captured-view.ts");
        const { editorSettled, viewportSettled } = (await import(
            path + "readiness.js"
        )) as typeof import("../fixtures/readiness.ts");
        const { createComparisonRows } = (await import(
            path + "rows.js"
        )) as typeof import("../../src/core/comparison-rows.ts");
        const workspace = new Workspace(),
            source = workspace.createTextResource({
                title: "Activity",
                key: { scope: "test", resource: "activity", variant: "text" },
                text: "const sample = 123;\n".repeat(100)
            });
        const host = document.createElement("section");
        host.style.cssText = "height:220px;width:800px;position:fixed;top:0;left:0";
        document.body.append(host);
        const { editor, input, setComparisonRows } = mountEditor(host, workspace, source.documentId),
            viewport = editor.viewport;
        const forbidden = () => {
            throw new Error("Readiness collected metrics");
        };
        const readyViewport = { ...viewport, metrics: forbidden },
            readyEditor = { ...editor, viewport: readyViewport, metrics: forbidden };
        const ready = () => editorSettled(readyEditor),
            frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const settle = async () => {
            for (let i = 0; i < 60; i++) {
                await frame();
                if (ready()) return;
            }
            throw new Error("Editor did not settle");
        };
        const states: Record<string, unknown> = {};
        const state = (name: string) => {
            states[name] = {
                input: editor.activity(),
                painted: viewport.activity(),
                ready: ready(),
                idle: isEditorIdle(editor)
            };
        };
        try {
            state("mount");
            await settle();
            editor.focus();
            await settle();
            const idleInput = editor.activity(),
                idleViewport = viewport.activity();
            const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!;
            const rectangle = Element.prototype.getBoundingClientRect,
                computed = window.getComputedStyle;
            let valueReads = 0,
                layoutReads = 0;
            Object.defineProperty(input, "value", {
                configurable: true,
                get() {
                    valueReads++;
                    return descriptor.get!.call(this);
                },
                set(value: string) {
                    descriptor.set!.call(this, value);
                }
            });
            Element.prototype.getBoundingClientRect = function () {
                layoutReads++;
                return rectangle.call(this);
            };
            window.getComputedStyle = (...args) => {
                layoutReads++;
                return computed(...args);
            };
            const metricCaptures = new Set<object>(),
                activityCaptures = new Set<object>();
            let metricValueReads = 0;
            try {
                for (let i = 0; i < 1000; i++) {
                    metricCaptures.add(editor.metrics());
                    metricCaptures.add(viewport.metrics());
                }
                metricValueReads = valueReads;
                valueReads = 0;
                layoutReads = 0;
                for (let i = 0; i < 1000; i++) {
                    activityCaptures.add(editor.activity());
                    activityCaptures.add(viewport.activity());
                    if (!ready() || !viewportSettled(readyViewport))
                        throw new Error("Unchanged owner became unsettled");
                }
            } finally {
                Reflect.deleteProperty(input, "value");
                Element.prototype.getBoundingClientRect = rectangle;
                window.getComputedStyle = computed;
            }
            const polling = {
                metricCaptures: metricCaptures.size,
                metricValueReads,
                activityCaptures: activityCaptures.size,
                valueReads,
                layoutReads,
                inputStable: editor.activity() === idleInput,
                viewportStable: viewport.activity() === idleViewport,
                frozen:
                    Object.isFrozen(idleInput) &&
                    Object.isFrozen(idleViewport) &&
                    Object.isFrozen(idleViewport.selectionSet)
            };
            editor.view.setSelection({ expectedRevision: 0, selection: { anchor: 6, head: 6 } });
            state("selection queued");
            const selectionStale = viewport.activity().selectionSet !== editor.view.getSnapshot().selectionSet;
            await settle();
            state("selection painted");
            host.remove();
            workspace.edit({
                documentId: source.documentId,
                expectedRevision: 0,
                edits: [{ from: 0, to: 0, insert: "//" }],
                origin: "host"
            });
            state("revision queued");
            await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            if (viewport.activity().revision !== 0) throw new Error("Detached viewport painted a revision.");
            document.body.append(host);
            await settle();
            state("revision painted");
            const buffer = workspace.document(source.documentId).buffer;
            editor.view.folding.setRanges(editor.view.folding.getSnapshot(), [
                { id: "fold", from: buffer.offsetAt(3), to: buffer.offsetAt(8), collapsed: true }
            ]);
            state("fold queued");
            const foldStale = viewport.activity().foldGeneration !== editor.view.folding.getSnapshot().generation;
            await settle();
            state("fold painted");
            const folds = editor.view.folding.getSnapshot(),
                cursor = createComparisonRows(buffer, buffer, Object.freeze([]), folds.index, folds.index);
            let alignment = cursor.next(4096);
            while (!alignment.result) alignment = cursor.next(4096);
            cursor.dispose();
            setComparisonRows({
                documentId: source.documentId,
                revision: 1,
                foldGeneration: folds.generation,
                id: 42,
                lineHeight: viewport.getSnapshot().lineHeight,
                index: alignment.result.working
            });
            state("alignment queued");
            await settle();
            state("alignment painted");
            setComparisonRows(undefined);
            await settle();
            state("alignment cleared");
            const observedInput: string[] = [];
            const stopInput = editor.subscribe(() => observedInput.push(editor.getSnapshot().input));
            const insertion = editor.captureInsertion()!;
            state("insertion captured");
            insertion.cancel();
            state("insertion cancelled");
            input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
            state("composition queued");
            await settle();
            state("composition painted");
            input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
            await settle();
            state("composition ended");
            const held = editor.captureInsertion()!;
            editor.dispose();
            state("disposed");
            stopInput();
            return {
                observedInput,
                comparisonSetterExposed: "setComparisonRows" in viewport,
                polling,
                states,
                selectionStale,
                foldStale,
                insertionAborted: held.signal.aborted,
                oldCapturesUnchanged:
                    idleInput.input === "idle" &&
                    !idleViewport.disposed &&
                    idleViewport.revision === 0 &&
                    idleViewport.alignmentId === null,
                disposedStable: editor.activity() === editor.activity() && viewport.activity() === viewport.activity()
            };
        } finally {
            editor.dispose();
            workspace.release(source.documentId, { discard: true });
            host.remove();
        }
    });
    await testInfo.attach("owner-activity", { body: JSON.stringify(result), contentType: "application/json" });
    expect(result.observedInput).toEqual(["host-insertion", "idle", "composing", "idle", "host-insertion", "idle"]);
    expect(result.polling).toEqual({
        metricCaptures: 2000,
        metricValueReads: 1000,
        activityCaptures: 2,
        valueReads: 0,
        layoutReads: 0,
        inputStable: true,
        viewportStable: true,
        frozen: true
    });
    expect(result).toMatchObject({
        comparisonSetterExposed: false,
        selectionStale: true,
        foldStale: true,
        insertionAborted: true,
        oldCapturesUnchanged: true,
        disposedStable: true
    });
    for (const name of [
        "mount",
        "selection queued",
        "revision queued",
        "fold queued",
        "alignment queued",
        "composition queued"
    ])
        expect(result.states[name], name).toMatchObject({ ready: false, painted: { pending: true, disposed: false } });
    for (const name of [
        "selection painted",
        "revision painted",
        "fold painted",
        "alignment painted",
        "alignment cleared",
        "insertion cancelled",
        "composition ended"
    ])
        expect(result.states[name], name).toMatchObject({
            ready: true,
            painted: { pending: false },
            input: { input: "idle" }
        });
    expect(result.states["revision queued"]).toMatchObject({ painted: { revision: 0 } });
    expect(result.states["revision painted"]).toMatchObject({ painted: { revision: 1 } });
    expect(result.states["alignment queued"]).toMatchObject({ painted: { aligned: false, alignmentId: null } });
    expect(result.states["alignment painted"]).toMatchObject({ painted: { aligned: true, alignmentId: 42 } });
    expect(result.states["alignment cleared"]).toMatchObject({ painted: { aligned: false, alignmentId: null } });
    expect(result.states["insertion captured"]).toMatchObject({
        idle: false,
        ready: false,
        input: { input: "host-insertion" }
    });
    expect(result.states["composition painted"]).toMatchObject({
        idle: false,
        ready: true,
        painted: { pending: false },
        input: { input: "composing" }
    });
    expect(result.states["composition ended"]).toMatchObject({ idle: true, input: { input: "idle" } });
    expect(result.states["disposed"]).toMatchObject({ idle: false });
    expect(result.states["disposed"]).toMatchObject({
        ready: false,
        input: { input: "idle" },
        painted: { disposed: true, pending: false }
    });
});
