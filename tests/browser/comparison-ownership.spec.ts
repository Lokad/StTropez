import { resolve } from "node:path";
import { test, expect } from "./fixtures.ts";
import { fixtureModules } from "../helpers/fixture-modules.ts";

const serveModules = fixtureModules(
    {
        core: "src/index.ts",
        diff: "tests/fixtures/comparison/controlled-diff.ts",
        find: "src/browser/find.ts",
        comparison: "src/browser/comparison.ts",
        tools: "src/browser/index.ts"
    },
    [
        {
            name: "controlled-diff",
            setup(builder) {
                builder.onResolve({ filter: /^\.\/diff\.ts$/ }, () => ({
                    path: resolve("tests/fixtures/comparison/controlled-diff.ts")
                }));
            }
        }
    ]
);

test.beforeEach(async ({ page }) => {
    await serveModules(page, "/comparison-ownership/");
    await page.goto("/comparison/");
});

test("independent comparison modules share workspace identity and release retained baselines after their owners", async ({
    page
}) => {
    const result = await page.evaluate(async () => {
        const path = "/comparison-ownership/";
        const { Workspace, TextBuffer } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        // Distinct module URLs exercise two views that share the same core module.
        const first = (await import(path + "comparison.js?one")) as typeof import("../../src/browser/comparison.ts");
        const second = (await import(path + "comparison.js?two")) as typeof first;
        const workspace = new Workspace(),
            source = workspace.createTextResource({
                title: "Working",
                key: { scope: "test", resource: "source", variant: "working" },
                text: "working"
            });
        const view = workspace.createDocumentView(source.documentId);
        const host = document.createElement("section");
        document.body.append(host);
        const baseline = { text: TextBuffer.from("head\n  needle\nend"), version: "one" };
        let hiddenThroughout = true;
        const stopInventory = workspace.subscribe(() => {
            const state = workspace.getSnapshot();
            hiddenThroughout &&=
                state.resources.length === 1 &&
                state.resources[0]!.documentId === source.documentId &&
                state.documents.length === 1 &&
                state.documents[0]!.documentId === source.documentId;
        });
        const one = first.mountTextComparison(host, workspace, { working: view, baseline });
        const secondHost = document.createElement("section");
        document.body.append(secondHost);
        for (const [occupied, reason] of [
            [host, "host"],
            [secondHost, "view"]
        ] as const) {
            try {
                second.mountTextComparison(occupied, workspace, { working: view, baseline });
                throw new Error("Duplicate mount succeeded");
            } catch (error) {
                if (!(error instanceof Error && error.message.includes(reason) && error.message.includes("Dispose")))
                    throw error;
            }
        }
        const two = second.mountTextComparison(
            secondHost,
            workspace,
            { working: source.documentId, baseline },
            { controls: false }
        );
        const { createFindController } = (await import(path + "find.js")) as typeof import("../../src/browser/find.ts");
        const editor = one.panes.baseline,
            old = workspace.resource(editor.view.documentId),
            oldLease = workspace.acquire(old.documentId);
        const distinct = old.documentId !== two.panes.baseline.view.documentId;
        const internal = old.metadata.getSnapshot().visibility === "internal";
        const initial = workspace.document(editor.view.documentId),
            find = createFindController(editor);
        editor.configure({ language: { folds: (document) => [{ from: 0, to: document.buffer.offsetAt(2) - 1 }] } });
        const folds = editor.folding!;
        const wait = async (ready: () => boolean) => {
            const until = performance.now() + 5000;
            while (!ready()) {
                if (performance.now() > until) throw new Error("Reference tools did not settle.");
                await new Promise<void>((resolve) => setTimeout(resolve, 10));
            }
        };
        editor.configure({ columnRulers: [72] });
        find.setQuery("needle");
        await wait(
            () =>
                folds.getSnapshot().status === "ready" &&
                find.getSnapshot().count === 1 &&
                one.getSnapshot().canNavigate
        );
        const defaultWorking = one.activePane() === one.panes.working;
        const folded = editor.commands.run("fold.collapse-all"),
            activeReference = one.activePane() === editor && editor.getSnapshot().focused;
        const retired = one.hunkAt(0)!,
            next = initial.buffer.replace(initial.buffer.length, initial.buffer.length, "\nneedle");
        const refresh = (version: string, buffer = next) => one.controller.replaceBaseline({ text: buffer, version });
        if (!refresh("two")) throw new Error("Reference refresh failed.");
        const revision = workspace.document(editor.view.documentId).revision;
        if (!refresh("three", TextBuffer.from(next.text()))) throw new Error("Equal reference refresh failed.");
        if (workspace.document(editor.view.documentId).revision !== revision)
            throw new Error("Equal refresh changed the text revision.");
        await wait(
            () =>
                one.getSnapshot().canNavigate &&
                find.getSnapshot().count === 2 &&
                folds.getSnapshot().status === "ready" &&
                folds.getSnapshot().revision === revision
        );
        await wait(() => !!editor.element.querySelector('.st-fold-summary[data-label*="contains changes"]'));
        const afterRefresh = {
            stable: one.panes.baseline === editor,
            oldText: initial.text(),
            text: workspace.document(editor.view.documentId).text(),
            retiredRejected: !retired.revert(),
            rulers: editor.settings().columnRulers,
            query: find.getSnapshot().query,
            folded,
            collapsed: folds.getSnapshot().collapsed,
            defaultWorking,
            activeReference
        };
        const current = workspace.resource(one.panes.baseline.view.documentId),
            currentLease = workspace.acquire(current.documentId);
        one.dispose();
        one.dispose();
        two.dispose();
        stopInventory();
        const afterDestroy = {
            children: host.childElementCount,
            controllers: [one.controller.getSnapshot().status, two.controller.getSnapshot().status],
            leases: workspace.metrics().leases,
            views: workspace.metrics().views,
            subscriptions: workspace.metrics().subscriptions,
            retained: [old.metadata.getSnapshot().state, current.metadata.getSnapshot().state]
        };
        oldLease.dispose();
        currentLease.dispose();
        await Promise.resolve();
        const afterRelease = {
            documents: workspace.metrics().documents,
            retained: [old.metadata.getSnapshot().state, current.metadata.getSnapshot().state]
        };
        view.dispose();
        workspace.release(source.documentId);
        host.remove();
        secondHost.remove();
        return {
            distinct,
            internal,
            hiddenThroughout,
            afterRefresh,
            afterDestroy,
            afterRelease,
            leases: workspace.metrics().leases
        };
    });
    expect(result).toEqual({
        distinct: true,
        internal: true,
        hiddenThroughout: true,
        afterRefresh: {
            stable: true,
            oldText: "head\n  needle\nend",
            text: "head\n  needle\nend\nneedle",
            retiredRejected: true,
            rulers: [72],
            query: "needle",
            folded: true,
            collapsed: 1,
            defaultWorking: true,
            activeReference: true
        },
        afterDestroy: {
            children: 0,
            controllers: ["disposed", "disposed"],
            leases: 3,
            views: 1,
            subscriptions: 0,
            retained: ["ready", "ready"]
        },
        afterRelease: { documents: 1, retained: ["released", "released"] },
        leases: 0
    });
});

test("a document reference follows edits in its source editor and stays read-only in review", async ({ page }) => {
    const result = await page.evaluate(async () => {
        const path = "/comparison-ownership/",
            { Workspace } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        const { mountTextComparison, mountTextEditor } = (await import(
            path + "tools.js"
        )) as typeof import("../../src/browser/index.ts");
        const workspace = new Workspace();
        const resource = (name: string) =>
            workspace.createTextResource({
                title: name,
                key: { scope: "review", resource: name, variant: "source" },
                text: "a"
            }).documentId;
        const working = resource("working"),
            baseline = resource("baseline");
        const host = document.createElement("section");
        host.id = "follow-document";
        document.body.append(host);
        const pane = () => host.appendChild(document.createElement("div"));
        const source = mountTextEditor(pane(), workspace, baseline, { ariaLabel: "Reference source editor" });
        const review = mountTextComparison(pane(), workspace, { working, baseline });
        review.setRowsAligned(true);
        review.setScrollLinked(false);
        for (const pane of Object.values(review.panes)) {
            pane.view.setSelection({
                expectedRevision: pane.view.getSnapshot().revision,
                selection: { anchor: 1, head: 1 }
            });
        }
        const captured = review.captureView();
        const temporary = pane();
        const other = mountTextComparison(temporary, workspace, { working: baseline, baseline });
        const restoredToOther = other.restoreView(captured);
        other.dispose();
        const differentBaseline = mountTextComparison(temporary, workspace, { working, baseline: working });
        const restored = differentBaseline.restoreView(captured);
        const state = differentBaseline.getSnapshot();
        const partial = {
            restored,
            aligned: state.alignment.enabled,
            linked: state.scrollLinked,
            working: differentBaseline.panes.working.view.getSnapshot().selection.head,
            reference: differentBaseline.panes.baseline.view.getSnapshot().selection.head
        };
        differentBaseline.dispose();
        const view = workspace.createDocumentView(working);
        const first = mountTextComparison(temporary, workspace, { working: view, baseline });
        const saved = first.captureView();
        first.dispose();
        view.setSelection({ expectedRevision: 0, selection: { anchor: 0, head: 1 } });
        const reopened = mountTextComparison(temporary, workspace, { working: view, baseline });
        reopened.restoreView(saved);
        const liveSelection = view.getSnapshot().selection;
        reopened.dispose();
        view.dispose();
        host.addEventListener(
            "release",
            () => {
                review.dispose();
                source.dispose();
                host.remove();
            },
            { once: true }
        );
        return {
            followsReference: review.panes.baseline.view.documentId === baseline,
            restoredToOther,
            partial,
            liveSelection
        };
    });
    expect(result).toEqual({
        liveSelection: expect.objectContaining({ anchor: 0, head: 1 }),
        followsReference: true,
        restoredToOther: { status: "stale" },
        partial: {
            restored: { status: "done", value: undefined },
            aligned: true,
            linked: false,
            working: 1,
            reference: 0
        }
    });
    const host = page.locator("#follow-document"),
        source = host.getByRole("textbox", { name: "Reference source editor" });
    const reference = host.getByRole("textbox", { name: "Comparison baseline source" });
    await expect(host.locator(".st-comparison-controls output")).toHaveText("No changes");
    await source.press("End");
    await source.pressSequentially("b");
    await expect(host.locator(".st-comparison-removed")).toHaveText("b");
    await expect(host.locator(".st-comparison-controls output")).toHaveText("Change 1 of 1");
    await reference.pressSequentially("x");
    await expect(reference).toHaveAttribute("readonly", "");
    await expect(host.locator(".st-comparison-removed")).toHaveText("b");
    await source.press("Control+z");
    await expect(host.locator(".st-comparison-controls output")).toHaveText("No changes");
    await host.dispatchEvent("release");
});

type Presentation = {
    capture: () => {
        status: string;
        revision: number;
        hunks: number;
        paints: readonly { revision: number; text: string; color: string }[];
        staleRevert: boolean;
        currentRevert: boolean;
    };
    release: () => void;
    refresh: () => boolean;
    dispose: () => void;
};

test("browser comparison work yields within its time and iteration limits and cancels its next turn", async ({
    page
}) => {
    const results = await page.evaluate(async () => {
        const path = "/comparison-ownership/";
        const { Workspace, TextBuffer } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        const { diffStep } = (await import(
            path + "diff.js"
        )) as typeof import("../fixtures/comparison/controlled-diff.ts");
        const { mountTextComparison } = (await import(
            path + "comparison.js"
        )) as typeof import("../../src/browser/comparison.ts");
        const timeout = window.setTimeout,
            clear = window.clearTimeout,
            next = diffStep.next;
        const clock = Object.getOwnPropertyDescriptor(performance, "now"),
            tasks = new Map<number, () => void>();
        let serial = 0,
            now = 0,
            calls = 0,
            work = 0,
            clockRate = 1;
        window.setTimeout = ((callback: TimerHandler) => {
            if (typeof callback !== "function") throw new Error("Expected a scheduled function.");
            const id = ++serial;
            tasks.set(id, () => callback());
            return id;
        }) as typeof window.setTimeout;
        window.clearTimeout = (id) => {
            if (typeof id === "number") tasks.delete(id);
        };
        Object.defineProperty(performance, "now", { configurable: true, value: () => now });
        // A controlled cost per work unit exposes whether a large advance can prevent
        // the browser owner from checking its clock. No machine-speed timing assertion.
        diffStep.next = function (budget = 32768) {
            now += (budget / 1024) * clockRate;
            calls++;
            work += budget;
            return Object.freeze({
                status: "running",
                work,
                readUnits: 0,
                lineEdits: 0,
                hunks: Object.freeze([]),
                failure: null
            });
        };
        const results: {
            clockRate: number;
            calls: number;
            elapsed: number;
            work: number;
            pending: number;
            cancelled: boolean;
        }[] = [];
        try {
            for (const rate of [1, 0]) {
                clockRate = rate;
                const workspace = new Workspace(),
                    source = workspace.createTextResource({
                        title: "Working",
                        key: { scope: "test", resource: "budget", variant: "working" },
                        text: "working"
                    });
                const host = document.createElement("section");
                document.body.append(host);
                const baseline = { text: TextBuffer.from("baseline"), version: "one" };
                const mounted = mountTextComparison(host, workspace, { working: source.documentId, baseline });
                try {
                    now = calls = work = 0;
                    const queued = tasks.entries().next().value;
                    if (!queued) throw new Error("Missing comparison work.");
                    tasks.delete(queued[0]);
                    queued[1]();
                    const pending = tasks.size,
                        measured = mounted.metrics(),
                        prior = calls;
                    mounted.dispose();
                    const terminal = mounted.metrics();
                    if (
                        terminal.maxStepMs !== measured.maxStepMs ||
                        terminal.totalStepMs !== measured.totalStepMs ||
                        !mounted.getSnapshot().disposed
                    )
                        throw new Error("Disposal lost comparison measurements or terminal presentation state.");
                    for (const run of tasks.values()) run();
                    results.push({
                        clockRate,
                        calls,
                        elapsed: measured.maxStepMs,
                        work,
                        pending,
                        cancelled:
                            tasks.size === 0 &&
                            calls === prior &&
                            workspace.metrics().leases === 0 &&
                            workspace.metrics().subscriptions === 0
                    });
                } finally {
                    mounted.dispose();
                    workspace.release(source.documentId, { discard: true });
                    host.remove();
                }
            }
        } finally {
            window.setTimeout = timeout;
            window.clearTimeout = clear;
            diffStep.next = next;
            if (clock) Object.defineProperty(performance, "now", clock);
            else Reflect.deleteProperty(performance, "now");
        }
        return results;
    });
    expect(results).toEqual([
        { clockRate: 1, calls: 1, elapsed: 4, work: 4096, pending: 1, cancelled: true },
        { clockRate: 0, calls: 32, elapsed: 0, work: 131072, pending: 1, cancelled: true }
    ]);
});
declare global {
    interface Window {
        comparisonPresentation: Presentation;
    }
}

test("typing below an aligned gap keeps the scrolled row in place on every paint", async ({ page }) => {
    const positions = await page.evaluate(async () => {
        const path = "/comparison-ownership/";
        const { Workspace, TextBuffer } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        const { mountTextComparison } = (await import(
            path + "comparison.js"
        )) as typeof import("../../src/browser/comparison.ts");
        const rows = Array.from({ length: 120 }, (_, i) => "row " + i);
        const workspace = new Workspace(),
            source = workspace.createTextResource({
                title: "Aligned",
                key: { scope: "test", resource: "aligned", variant: "working" },
                text: rows.slice(12).join("\n")
            });
        const host = document.createElement("section");
        host.style.cssText = "height:300px;width:800px;position:fixed;inset:0";
        document.body.append(host);
        const comparison = mountTextComparison(
            host,
            workspace,
            { working: source.documentId, baseline: { text: TextBuffer.from(rows.join("\n")), version: "saved" } },
            { rowsAligned: true, controls: false }
        );
        const editor = comparison.panes.working,
            viewport = editor.viewport,
            line = 40;
        const settle = async () => {
            for (let frame = 0; frame < 120; frame++) {
                await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
                const state = comparison.metrics();
                if (
                    state.alignment.status === "ready" &&
                    !state.pendingScroll &&
                    !viewport.activity().pending &&
                    !comparison.panes.baseline.viewport.activity().pending
                )
                    return;
            }
            throw new Error("Alignment did not settle");
        };
        try {
            await settle();
            editor.reveal({ line, column: 1 }, { select: true, focus: true, align: "center" });
            await settle();
            const position = () => [
                viewport.element.querySelector(`.st-viewport-row[data-line="${line - 2}"]`)?.getBoundingClientRect()
                    .top,
                viewport.element.scrollTop,
                comparison.panes.baseline.viewport.element.scrollTop
            ];
            const before = position(),
                frames: (typeof before)[] = [];
            const record = () => {
                frames.push(position());
            };
            const stop = viewport.onRender(record);
            const stopReference = comparison.panes.baseline.viewport.onRender(record);
            document.execCommand("insertText", false, "x");
            viewport.flush();
            await settle();
            const lengths: number[] = [];
            for (const command of ["newline", "delete-lines", "undo", "undo"]) {
                editor.commands.run(command);
                viewport.flush();
                await settle();
                lengths.push(workspace.document(source.documentId).buffer.lineCount);
            }
            stop();
            stopReference();
            return { before, frames, lengths, text: workspace.document(source.documentId).buffer.line(line).text };
        } finally {
            comparison.dispose();
            workspace.release(source.documentId, { discard: true });
            host.remove();
        }
    });
    expect(positions.text).toContain("x");
    expect(positions.lengths).toEqual([109, 108, 109, 108]);
    expect(positions.before[0]).toEqual(expect.any(Number));
    expect(positions.before[1]).toBeGreaterThan(0);
    expect(positions.frames.length).toBeGreaterThan(0);
    for (const frame of positions.frames) expect(frame).toEqual(positions.before);
});

test("review highlights survive every typing paint while exact comparison work is held", async ({ page }) => {
    await page.evaluate(async () => {
        const path = "/comparison-ownership/";
        const { Workspace, TextBuffer } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        const { diffStep } = (await import(
            path + "diff.js"
        )) as typeof import("../fixtures/comparison/controlled-diff.ts");
        const { mountTextComparison } = (await import(
            path + "comparison.js"
        )) as typeof import("../../src/browser/comparison.ts");
        const workspace = new Workspace(),
            source = workspace.createTextResource({
                title: "Working",
                key: { scope: "test", resource: "paint", variant: "working" },
                text: "old\n" + "unchanged\n".repeat(4000)
            });
        const host = document.createElement("section");
        host.id = "held-comparison";
        host.style.height = "540px";
        document.body.append(host);
        const mounted = mountTextComparison(host, workspace, {
            working: source.documentId,
            baseline: { text: TextBuffer.from("new\n" + "unchanged\n".repeat(4000)), version: "one" }
        });
        await new Promise<void>((resolve) => {
            const stop = mounted.controller.subscribe(() => {
                if (mounted.controller.getSnapshot().status === "ready") {
                    stop();
                    resolve();
                }
            });
        });
        const exact = mounted.hunkAt(0)!;
        mounted.panes.working.view.setSelection({ expectedRevision: 0, selection: { anchor: 1, head: 1 } });
        mounted.panes.working.focus();
        const next = diffStep.next;
        diffStep.next = function () {
            return Object.freeze({
                status: "running",
                work: 0,
                readUnits: 0,
                lineEdits: 0,
                hunks: Object.freeze([]),
                failure: null
            });
        };
        const paints: { revision: number; text: string; color: string }[] = [];
        mounted.panes.working.viewport.onRender(() => {
            const revision = workspace.document(source.documentId).revision;
            if (!revision) return;
            const marked = mounted.panes.working.viewport.element.querySelector(".st-comparison-added");
            paints.push({
                revision,
                text: marked?.textContent ?? "",
                color: marked ? getComputedStyle(marked).backgroundColor : ""
            });
        });
        window.comparisonPresentation = {
            capture: () => {
                const s = mounted.controller.getSnapshot();
                return {
                    status: s.status,
                    revision: s.working!.revision,
                    hunks: s.hunks.length,
                    paints,
                    staleRevert: exact.revert(),
                    currentRevert: mounted.controller.hunkAt(0)?.revert() ?? false
                };
            },
            release: () => {
                diffStep.next = next;
            },
            refresh: () => {
                return mounted.controller.replaceBaseline({
                    text: TextBuffer.from("replacement reference"),
                    version: "two"
                });
            },
            dispose: () => {
                diffStep.next = next;
                mounted.dispose();
                workspace.release(source.documentId, { discard: true });
                host.remove();
            }
        };
    });
    try {
        const root = page.locator("#held-comparison"),
            preview = root.locator(".st-comparison-preview"),
            status = root.locator(".st-comparison-controls output");
        await expect(preview).toBeVisible();
        const fill = await root
            .locator(".st-comparison-added")
            .first()
            .evaluate((mark) => getComputedStyle(mark).backgroundColor);
        const previewText = await preview.innerText(),
            before = await preview.boundingBox(),
            initialStatus = await status.boundingBox();
        const panes = root.locator(".st-comparison-panes"),
            initialPanes = await panes.boundingBox();
        await page.keyboard.type("Z");
        await page.evaluate(
            () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        );
        const held = await page.evaluate(() => window.comparisonPresentation.capture());
        expect(held).toMatchObject({
            status: "running",
            revision: 1,
            hunks: 1,
            staleRevert: false,
            currentRevert: false
        });
        expect(held.paints.length).toBeGreaterThan(0);
        for (const paint of held.paints) {
            expect(paint.text).toBe("oZld");
            expect(paint.color).toBe(fill);
        }
        await expect(root.getByRole("button", { name: "Use baseline", exact: true })).toBeDisabled();
        await expect(root.getByRole("button", { name: "Next change", exact: true })).toBeDisabled();
        await expect(status).toHaveAttribute("aria-busy", "true");
        await expect.poll(() => status.evaluate((el) => getComputedStyle(el, "::after").visibility)).toBe("visible");
        await expect(status.locator("span")).toBeHidden();
        expect(await preview.innerText()).toBe(previewText);
        expect((await preview.boundingBox())!.height).toBe(before!.height);
        expect((await panes.boundingBox())!.height).toBe(initialPanes!.height);
        expect((await status.boundingBox())!.width).toBe(initialStatus!.width);
        await page.evaluate(() => window.comparisonPresentation.release());
        await expect(root.locator(".st-comparison")).toHaveAttribute("data-status", "ready");
        await expect(root.locator(".st-comparison-added")).toHaveText("oZld");
        await expect(preview).toContainText("oZld");
        await expect(status.locator("span")).toBeVisible();
        expect(
            await preview.evaluate((node) => window.comparisonPresentation.refresh() && (node as HTMLElement).hidden)
        ).toBe(true);
    } finally {
        await page.evaluate(() => window.comparisonPresentation.dispose());
    }
});

test("saved review follows canonical acknowledgements and adoptions without replacing the pane", async ({ page }) => {
    const fixture = await page.evaluateHandle(async () => {
        const path = "/comparison-ownership/";
        const { Workspace, TextBuffer } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        const { mountTextComparison } = (await import(
            path + "tools.js"
        )) as typeof import("../../src/browser/index.ts");
        const workspace = new Workspace();
        const file = workspace.createTextResource({ title: "Note", text: "before" });
        const host = document.body.appendChild(document.createElement("section"));
        const review = mountTextComparison(host, workspace, { working: file.documentId, baseline: "saved" });
        const pane = review.panes.baseline;
        workspace.replaceText(file.documentId, "draft", { expectedRevision: 0, origin: "human", history: "record" });
        return {
            ready: () => review.getSnapshot().canRevert,
            save: async () => {
                const shown = review.hunkAt(0)!;
                const ticket = workspace.captureSave(file.documentId);
                if (ticket.status !== "done") throw new Error("Save unavailable.");
                await ticket.value.run(() => ({
                    kind: "saved",
                    serverVersion: "1",
                    canonical: "canonical",
                    applyCanonical: false
                }));
                return { expired: !shown.revert(), working: workspace.document(file.documentId).text() };
            },
            baseline: () => workspace.document(pane.view.documentId).text(),
            equalBaseline(version: string) {
                review.setRowsAligned(true);
                review.controller.replaceBaseline({ text: TextBuffer.from(pane.document().text()), version });
            },
            aligned() {
                const painted = pane.viewport.activity(),
                    working = review.panes.working.viewport.activity();
                return (
                    review.metrics().alignment.status === "ready" &&
                    painted.aligned &&
                    painted.alignmentId === working.alignmentId
                );
            },
            adopt() {
                review.controller.replaceBaseline({ text: TextBuffer.from("peer"), version: "2" });
                workspace.adoptSaved(file.documentId, {
                    expectedRevision: "latest",
                    text: "accepted",
                    serverVersion: "2",
                    history: "record"
                });
                const peer = workspace.document(pane.view.documentId).text();
                review.controller.replaceBaseline("saved");
                return { peer, stable: pane === review.panes.baseline };
            },
            dispose() {
                review.dispose();
                workspace.release(file.documentId);
                host.remove();
                return workspace.metrics().views;
            }
        };
    });
    await expect.poll(() => fixture.evaluate((f) => f.ready())).toBe(true);
    expect(await fixture.evaluate((f) => f.save())).toEqual({ expired: true, working: "draft" });
    await expect.poll(() => fixture.evaluate((f) => f.baseline())).toBe("canonical");
    await fixture.evaluate((f) => f.equalBaseline("same-canonical"));
    await expect.poll(() => fixture.evaluate((f) => f.aligned())).toBe(true);
    expect(await fixture.evaluate((f) => f.adopt())).toEqual({ peer: "peer", stable: true });
    await expect.poll(() => fixture.evaluate((f) => f.baseline())).toBe("accepted");
    await fixture.evaluate((f) => f.equalBaseline("same-accepted"));
    await expect.poll(() => fixture.evaluate((f) => f.aligned())).toBe(true);
    expect(await fixture.evaluate((f) => f.dispose())).toBe(0);
});
