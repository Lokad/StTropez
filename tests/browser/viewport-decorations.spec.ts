import { test, expect } from "./fixtures.ts";
import { editorModules as serveModules } from "../helpers/fixture-modules.ts";

test.beforeEach(async ({ page }) => {
    await serveModules(page, "/viewport-decorations/");
    await page.goto("/viewport/");
});

test("decorated viewport bounds endpoint reads and preserves overlap order, selection styling and child identity", async ({
    page
}) => {
    const result = await page.evaluate(async () => {
        const path = "/viewport-decorations/";
        const { Workspace } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        const { mountTextEditor } = (await import(path + "browser.js")) as typeof import("../../src/browser/index.ts");
        const workspace = new Workspace(),
            source = workspace.createTextResource({
                title: "Paint",
                key: { scope: "test", resource: "paint", variant: "text" },
                text: "x".repeat(512)
            });
        const host = document.createElement("section"),
            style = document.createElement("style");
        host.style.cssText = "height:200px;width:1000px";
        style.textContent =
            ".paint-first { color: rgb(200, 20, 30) } .paint-second { background-color: rgb(10, 30, 60) }";
        document.body.append(host, style);
        let reads = 0,
            overlap = false;
        const disjoint = Array.from({ length: 256 }, (_, i) => ({
            get from() {
                reads++;
                return i * 2;
            },
            get to() {
                reads++;
                return i * 2 + 1;
            },
            className: "paint-first"
        }));
        const combined = [
            { from: 4, to: 8, className: "paint-first" },
            { from: 0, to: 6, className: "paint-second" },
            { from: 4, to: 5, className: "paint-first" },
            { from: 0, to: 512, className: "invalid .class" }
        ];
        const editor = mountTextEditor(host, workspace, source.documentId);
        const viewport = editor.viewport;
        const tokens = viewport.decorations.addProvider({ order: 0, provide: () => (overlap ? combined : disjoint) });
        try {
            reads = 0;
            viewport.flush();
            const endpointReads = reads,
                row = host.querySelector<HTMLElement>('.st-viewport-row[data-line="0"]')!;
            const exact = row.textContent === "x".repeat(512),
                colored = row.querySelectorAll(".paint-first").length;
            overlap = true;
            viewport.view.setSelection({ expectedRevision: 0, selection: { anchor: 3, head: 7 } });
            tokens.invalidate(0, 1);
            viewport.flush();
            const run = row.querySelector<HTMLElement>(".st-selection-run")!;
            const leaves = () => [...row.childNodes].flatMap((node) => (node === run ? [...run.childNodes] : [node]));
            const parts = leaves().map((node) => ({
                text: node.textContent,
                className: node instanceof HTMLElement ? node.className : ""
            }));
            const first = row.querySelector<HTMLElement>(".paint-first.paint-second")!,
                paint = getComputedStyle(first);
            const unselected = row.querySelector<HTMLElement>(".paint-second:not(.st-viewport-selected)")!;
            const color = paint.color,
                tokenBackground = paint.backgroundColor,
                selectedBackground = getComputedStyle(run).backgroundColor,
                decorationBackground = getComputedStyle(unselected).backgroundColor;
            const children = leaves(),
                texts = children.map((node) => node.firstChild);
            tokens.invalidate(0, 1);
            viewport.flush();
            const after = leaves(),
                reused = children.every((node, i) => after[i] === node && node.firstChild === texts[i]);
            return {
                endpointReads,
                exact,
                colored,
                parts,
                color,
                tokenBackground,
                selectedBackground,
                decorationBackground,
                reused
            };
        } finally {
            editor.dispose();
            workspace.release(source.documentId, { discard: true });
            host.remove();
            style.remove();
        }
    });
    expect(result).toMatchObject({
        endpointReads: 512,
        exact: true,
        colored: 256,
        color: "rgb(200, 20, 30)",
        tokenBackground: "rgba(0, 0, 0, 0)",
        selectedBackground: "rgb(36, 73, 107)",
        decorationBackground: "rgb(10, 30, 60)",
        reused: true
    });
    expect(result.parts).toEqual([
        { text: "xxx", className: "paint-second" },
        { text: "x", className: "paint-second st-viewport-selected" },
        { text: "x", className: "paint-first paint-second paint-first st-viewport-selected" },
        { text: "x", className: "paint-first paint-second st-viewport-selected" },
        { text: "x", className: "paint-first st-viewport-selected" },
        { text: "x", className: "paint-first" },
        { text: "x".repeat(504), className: "" }
    ]);
});

test("a retained diagnostic, swatch and point follow typing and history in a scrolled editor", async ({ page }) => {
    const painted = await page.evaluate(async () => {
        const path = "/viewport-decorations/";
        const { Workspace } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        const { mountTextEditor } = (await import(
            path + "browser.js"
        )) as typeof import("../../src/browser/text-editor.ts");
        const workspace = new Workspace(),
            target = 500;
        const lines = Array<string>(1000).fill("const item = 1;");
        lines[target] = "paint red";
        lines[target + 1] = "";
        const id = workspace.createTextResource({
            title: "Paint",
            key: { scope: "test", resource: "marks", variant: "text" },
            text: lines.join("\r\n")
        }).documentId;
        const host = document.createElement("div"),
            style = document.createElement("style");
        style.textContent = ".swatch { width: .7em; height: .7em; background: var(--color) }";
        host.style.cssText = "position:fixed;inset:0;width:700px;height:260px";
        document.body.append(style, host);
        const editor = mountTextEditor(host, workspace, id, { ariaLabel: "Layer source" });
        const visited: number[] = [];
        editor.decorations.addProvider({
            order: 0,
            provide: (line) => {
                visited.push(line.line);
                return [{ from: line.from, to: line.to, className: "test-token" }];
            }
        });
        const layer = editor.decorations.add({ order: 30 });
        const buffer = workspace.document(id).buffer,
            start = buffer.offsetAt(target),
            point = buffer.offsetAt(target + 1);
        editor.view.setSelection({ expectedRevision: 0, selection: { anchor: start, head: start } });
        editor.viewport.revealOffset(start);
        editor.viewport.flush();
        editor.focus();
        editor.viewport.flush();
        visited.length = 0;
        const range = {
            from: start + 6,
            to: start + 9,
            className: "test-diagnostic",
            before: "swatch",
            properties: { "--color": "rgb(189, 44, 31)" },
            afterLine: "<b>error</b>"
        };
        layer.set(0, [range, { from: point, to: point, className: "missing" }]);
        range.properties["--color"] = "black";
        editor.viewport.flush();
        const visits = [...visited],
            swatch = host.querySelector<HTMLElement>(".swatch")!,
            mark = host.querySelector<HTMLElement>(".missing")!;
        visited.length = 0;
        layer.set(0, [
            { ...range, properties: { "--color": "rgb(189, 44, 31)" } },
            { from: point, to: point, className: "missing-again" }
        ]);
        editor.viewport.flush();
        const changed = [...visited];
        const color = getComputedStyle(swatch).backgroundColor;
        const text = host.querySelector('.st-viewport-row[data-line="500"]')!.textContent;
        const pointMark = { from: point, to: point, className: "missing-again" };
        const annotation = {
            ...range,
            properties: { "--color": "rgb(189, 44, 31)" },
            afterLineColumn: 30,
            afterLineTitle: "Diagnostic details"
        };
        layer.set(0, [annotation, pointMark]);
        editor.viewport.flush();
        const label = host.querySelector<HTMLElement>('[data-ornament="aligned"]')!;
        const row = label.closest<HTMLElement>(".st-viewport-row")!.getBoundingClientRect();
        const box = label.getBoundingClientRect();
        const column = (box.left - row.left) / editor.viewport.getSnapshot().columnWidth;
        const tooltip = document.elementFromPoint(box.left + 2, box.top + box.height / 2)?.closest("[title]");
        const folds = editor.view.folding;
        folds.setRanges(folds.getSnapshot(), [
            { id: "body", from: start, to: buffer.offsetAt(target + 4), collapsed: true }
        ]);
        const fits = (column: number) => {
            layer.set(0, [{ ...annotation, afterLineColumn: column }, pointMark]);
            editor.viewport.flush();
            const summary = host.querySelector(".st-fold-summary")!.getBoundingClientRect();
            const label = host.querySelector('[data-ornament="aligned"]')!.getBoundingClientRect();
            const pane = host.querySelector(".st-viewport-layer")!.getBoundingClientRect();
            return summary.right < label.left && label.right <= pane.right + 1 && label.width > 20;
        };
        const afterFold = fits(1);
        host.style.width = "460px";
        editor.configure({ minimap: true });
        const beforeMinimap = fits(100);
        host.style.width = "700px";
        editor.configure({ minimap: false });
        folds.setRanges(folds.getSnapshot(), []);
        layer.set(0, [{ ...annotation, afterLineColumn: 1, afterLineTitle: "Updated" }, pointMark]);
        editor.viewport.flush();
        const updated = host.querySelector<HTMLElement>('[data-ornament="aligned"]')!;
        const stamp = () => {
            const line = host.querySelector<HTMLElement>('.st-viewport-row[data-line="500"]')!;
            const span = line.querySelector<HTMLElement>(".test-diagnostic:not([data-ornament])");
            return {
                text: line.textContent,
                word: span?.textContent,
                stale: layer.set(workspace.document(id).revision - 1, []),
                offset:
                    span &&
                    editor.viewport.hitTest(span.getBoundingClientRect().left + 1, span.getBoundingClientRect().top + 5)
                        ?.offset,
                revision: workspace.document(id).revision,
                start
            };
        };
        Object.assign(window, {
            inspectMarks: stamp,
            indentMany: () => {
                const doc = workspace.document(id);
                const edits = Array.from({ length: 200 }, (_, i) => {
                    const at = doc.buffer.offsetAt(i * 5);
                    return { from: at, to: at, insert: "  " };
                });
                return (
                    workspace.edit({ documentId: id, expectedRevision: doc.revision, edits, origin: "human" })
                        .status === "done"
                );
            },
            clearMarks: () => {
                layer.dispose();
                editor.viewport.flush();
                return layer.set(workspace.document(id).revision, []);
            }
        });
        return {
            visits,
            changed,
            text,
            label: label.dataset.label,
            markup: !!label.querySelector("b"),
            column,
            afterFold,
            beforeMinimap,
            tooltip: tooltip?.getAttribute("title"),
            title: updated.title,
            afterSource: updated.getBoundingClientRect().left > row.right,
            width: parseFloat(getComputedStyle(host.querySelector(".missing-again")!, "::after").width),
            replaced: !mark.isConnected,
            color
        };
    });
    expect(painted).toMatchObject({
        visits: [500, 501],
        changed: [501],
        replaced: true,
        text: "paint red",
        label: "<b>error</b>",
        markup: false,
        color: "rgb(189, 44, 31)"
    });
    expect(painted).toMatchObject({
        tooltip: "Diagnostic details",
        title: "Updated",
        afterSource: true,
        afterFold: true,
        beforeMinimap: true
    });
    expect(painted.column).toBeCloseTo(30, 1);
    expect(painted.width).toBeGreaterThan(1);
    const input = page.getByRole("textbox", { name: "Layer source", exact: true });
    const inspect = () =>
        page.evaluate(() =>
            (
                window as unknown as {
                    inspectMarks(): {
                        text: string;
                        word: string;
                        stale: boolean;
                        offset: number;
                        revision: number;
                        start: number;
                    };
                }
            ).inspectMarks()
        );
    await input.press("Home");
    await page.keyboard.insertText("// ");
    const start = (await inspect()).start;
    await expect
        .poll(inspect)
        .toMatchObject({ text: "// paint red", word: "red", stale: false, offset: start + 9, revision: 1 });
    await input.press("Control+z");
    await expect.poll(inspect).toMatchObject({ text: "paint red", word: "red", offset: start + 6, revision: 2 });
    await input.press("Control+y");
    await expect.poll(inspect).toMatchObject({ text: "// paint red", word: "red", offset: start + 9, revision: 3 });
    expect(await page.evaluate(() => (window as unknown as { indentMany(): boolean }).indentMany())).toBe(true);
    await input.press("Home");
    await page.keyboard.insertText("!");
    await expect
        .poll(inspect)
        .toMatchObject({ text: expect.stringContaining("!"), word: "red", offset: start + 212, revision: 5 });
    await expect(page.locator(".missing-again")).toHaveCount(1);
    await input.press("End");
    await input.press("Shift+ArrowDown");
    await input.press("Shift+ArrowDown");
    await input.press("Delete");
    await expect.poll(inspect).toMatchObject({ word: "red", revision: 6 });
    await expect(page.locator(".missing-again")).toHaveCount(0);
    await input.press("Control+z");
    await expect.poll(inspect).toMatchObject({ word: "red", revision: 7 });
    await expect(page.locator(".missing-again")).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { clearMarks(): boolean }).clearMarks())).toBe(false);
    await expect(page.locator(".swatch, .test-diagnostic, .missing-again")).toHaveCount(0);
});

test("a failed tokenizer seed retries on edit and an offscreen lexer exception preserves subsequent color", async ({
    page
}) => {
    const result = await page.evaluate(async () => {
        const path = "/viewport-decorations/";
        const { Workspace } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        const { mountTextEditor } = (await import(path + "browser.js")) as typeof import("../../src/browser/index.ts");
        const errors: string[] = [];
        const workspace = new Workspace({ onListenerError: (error) => errors.push(String(error)) });
        const id = workspace.createTextResource({
            title: "Lexer",
            key: { scope: "test", resource: "lexer", variant: "work" },
            text: "body\n".repeat(150) + "broken\n" + "body\n".repeat(150)
        }).documentId;
        const host = document.createElement("section");
        host.style.cssText = "height:160px;width:400px";
        document.body.append(host);
        const editor = mountTextEditor(host, workspace, id);
        try {
            editor.configure<boolean>({
                language: {
                    tokenizer: {
                        initialState() {
                            if (!errors.length) throw new Error("seed");
                            return false;
                        },
                        tokenize(line, inside) {
                            if (line.text === "broken") throw new Error("row");
                            const endState = inside || line.text.startsWith("!");
                            return {
                                endState,
                                decorations: [
                                    { from: line.from, to: line.to, className: endState ? "inside" : "outside" }
                                ]
                            };
                        }
                    }
                }
            });
            editor.viewport.flush();
            const plain = host.querySelector(".st-viewport-row")?.textContent;
            workspace.edit({
                documentId: id,
                origin: "human",
                expectedRevision: 0,
                edits: [{ from: 0, to: 0, insert: "!" }]
            });
            editor.reveal({ line: 280, column: 0 }, { align: "start" });
            editor.viewport.flush();
            const distant = '.st-viewport-row[data-line="280"] .inside';
            const limit = performance.now() + 5_000;
            while (!host.querySelector(distant) && performance.now() < limit)
                await new Promise((resolve) => requestAnimationFrame(resolve));
            const painted = host.querySelector(distant)?.textContent;
            editor.configure({
                language: {
                    tokenizer: {
                        initialState: () => ({ inside: false }) as never,
                        tokenize: () => {
                            throw new Error("An invalid seed reached the lexer.");
                        }
                    }
                }
            });
            editor.reveal({ line: 0, column: 0 });
            editor.viewport.flush();
            return { plain, painted, errors };
        } finally {
            editor.dispose();
            host.remove();
        }
    });
    expect(result).toEqual({
        plain: "body",
        painted: "body",
        errors: ["Error: seed", "Error: row", "TypeError: Invalid tokenizer state."]
    });
});

test("a distant pane receives the correct incoming lexical state after editing or reloading its document", async ({
    page
}) => {
    const result = await page.evaluate(async () => {
        const path = "/viewport-decorations/";
        const { Workspace } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        const { mountTextEditor } = (await import(path + "browser.js")) as typeof import("../../src/browser/index.ts");
        const workspace = new Workspace();
        const text = "body\n".repeat(1_500);
        const file = workspace.createTextResource({
            title: "Source",
            key: { scope: "test", resource: "source", variant: "work" },
            text
        });
        const host = document.createElement("main");
        host.style.cssText = "height:180px;width:400px";
        document.body.append(host);
        const editor = mountTextEditor(host, workspace, file.documentId);
        const reads: number[] = [];
        editor.configure<boolean>({
            language: {
                tokenizer: {
                    initialState: () => false,
                    tokenize(line, inside) {
                        reads.push(line.from);
                        const endState = line.text.startsWith("/*") || (inside && !line.text.startsWith("*/"));
                        return {
                            endState,
                            decorations: [{ from: line.from, to: line.to, className: endState ? "block" : "plain" }]
                        };
                    }
                }
            }
        });
        async function waitForPaint(className: string) {
            const end = performance.now() + 5_000;
            while (!host.querySelector(".st-viewport-row ." + className)) {
                if (performance.now() > end) throw new Error("Missing lexical class " + className);
                await new Promise((resolve) => requestAnimationFrame(resolve));
            }
        }
        const jump = () => {
            editor.reveal({ line: 1_200, column: 0 }, { align: "start" });
            editor.viewport.flush();
        };
        try {
            jump();
            const jumpReads = reads.length;
            await waitForPaint("plain");
            reads.length = 0;
            for (const [from, insert] of [
                [0, "new\n"],
                [4, "x"]
            ] as const) {
                workspace.edit({
                    documentId: file.documentId,
                    expectedRevision: workspace.document(file.documentId).revision,
                    origin: "host",
                    edits: [{ from, to: from, insert }]
                });
                editor.viewport.flush();
                const row = host.querySelector('.st-viewport-row[data-line="1200"]');
                if (row?.querySelector(".plain")?.textContent !== "body") throw new Error("Mapped row lost its color");
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
            const neutralReads = reads.length;
            reads.length = 0;
            const from = workspace.document(file.documentId).buffer.offsetAt(1_000);
            workspace.edit({
                documentId: file.documentId,
                expectedRevision: 2,
                origin: "human",
                edits: [{ from, to: from, insert: "/*" }]
            });
            await waitForPaint("block");
            const keptPrefix = reads.length > 0 && Math.min(...reads) === from;
            workspace.undo({ documentId: file.documentId, expectedRevision: 3 });
            await waitForPaint("plain");
            workspace.undo({ documentId: file.documentId, expectedRevision: 4 });
            workspace.undo({ documentId: file.documentId, expectedRevision: 5 });
            workspace.adoptSaved(file.documentId, {
                text: "/*" + text,
                expectedRevision: "latest",
                serverVersion: null,
                history: "reset"
            });
            jump();
            await waitForPaint("block");
            reads.length = 0;
            const source = workspace.document(file.documentId);
            const edits = [
                [20, " "],
                [1_100, "*/"]
            ] as const;
            workspace.edit({
                documentId: file.documentId,
                expectedRevision: source.revision,
                origin: "host",
                edits: edits.map(([line, insert]) => {
                    const from = source.buffer.offsetAt(line);
                    return { from, to: from, insert };
                })
            });
            await waitForPaint("plain");
            const keptInterior = !reads.includes(source.buffer.offsetAt(500) + 1);
            editor.dispose();
            return {
                jumpReads,
                neutralReads,
                keptPrefix,
                keptInterior,
                subscriptions: workspace.metrics().subscriptions
            };
        } finally {
            editor.dispose();
            host.remove();
        }
    });
    expect(result.jumpReads).toBeLessThan(1_200);
    expect(result.neutralReads).toBeLessThan(10);
    expect(result.keptPrefix).toBe(true);
    expect(result.keptInterior).toBe(true);
    expect(result.subscriptions).toBe(0);
});
