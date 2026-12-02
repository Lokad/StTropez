import { expect, test } from "./fixtures.ts";
import type { Locator } from "@playwright/test";

test("host shortcuts override Find and restore its bindings on disposal", async ({ page }) => {
    await page.goto("/controls/");
    const bindings = await page.evaluateHandle(async () => {
        const path = "/controls/app.js";
        const { editor } = (await import(path)) as typeof import("../fixtures/controls/main.ts");
        const calls: string[] = [];
        function bind(id: string, keys: string[], run: () => void) {
            return editor.commands.register({ id, label: id, run }, { keys, shared: true });
        }
        const host = bind("host.search", ["Mod+f", "Escape", "F3"], () => {
            calls.push("host");
        });
        const newest = bind("host.temporary", ["Mod+f"], () => {
            calls.push("temporary");
        });
        return { calls, host, newest };
    });
    const source = page.getByRole("textbox", { name: "colors.ts" });
    for (const key of ["Control+f", "Escape", "F3"]) await source.press(key);
    await bindings.evaluate((b) => b.newest());
    await source.press("Control+f");
    expect(await bindings.evaluate((b) => b.calls)).toEqual(["temporary", "host", "host", "host"]);
    await bindings.evaluate((b) => b.host());
    await source.press("Control+f");
    await expect(page.getByRole("textbox", { name: "Find text" })).toBeFocused();
    await bindings.dispose();
});

async function contrast(element: Locator, property = "color", descendant = "") {
    return element.evaluate(
        (root, { property, descendant }) => {
            const node = descendant ? root.querySelector(descendant) : root;
            if (!node) throw new Error("Missing contrast sample: " + descendant);
            const ctx = document.createElement("canvas").getContext("2d")!;
            const layers = [];
            for (let el: Element | null = node; el; el = el.parentElement)
                layers.push(getComputedStyle(el).backgroundColor);
            function paint(color: string) {
                ctx.fillStyle = color;
                ctx.fillRect(0, 0, 1, 1);
            }
            function luminance() {
                const rgb = ctx.getImageData(0, 0, 1, 1).data.slice(0, 3);
                const [r, g, b] = Array.from(rgb, (byte) => {
                    const v = byte / 255;
                    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
                });
                return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
            }
            paint("white");
            layers.reverse().forEach(paint);
            const background = luminance();
            paint(getComputedStyle(node).getPropertyValue(property));
            const text = luminance();
            return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
        },
        { property, descendant }
    );
}

test("a host palette keeps Find, completion and review text legible", async ({ page }) => {
    const source = page.getByRole("textbox", { name: "colors.ts" });
    for (const [background, foreground, selection] of [
        ["#f4f4f4", "#383a42", "#b7d7fa"],
        ["#131b27", "#e1e7ef", "#24496b"]
    ]) {
        const content = `:root {
            --st-background: ${background}; --st-foreground: ${foreground}; --st-selection: ${selection};
        }`;
        await page.goto("/controls/");
        await page.addStyleTag({ content });
        await source.press("Control+f");
        const query = page.getByRole("textbox", { name: "Find text" });
        await query.fill("accent");
        await expect(page.locator(".st-find-status")).toContainText("2");
        expect(await contrast(page.locator(".st-find-status"))).toBeGreaterThanOrEqual(4.5);
        await query.press("Enter");
        const current = page.locator(".st-search-current").first();
        const other = page.locator(".st-search-match:not(.st-search-current)").first();
        await expect(current).toBeVisible();
        await expect(other).toBeVisible();
        for (const mark of [current, other]) await expect.poll(() => contrast(mark)).toBeGreaterThanOrEqual(4.5);
        const inactiveFill = await other.evaluate((node) => getComputedStyle(node).backgroundColor);
        await expect(current).not.toHaveCSS("background-color", inactiveFill);
        await query.press("Escape");
        await source.press("Control+Home");
        await source.press("Control+Space");
        const options = page.getByRole("option");
        await expect(options.first()).toBeVisible();
        for (const row of [options.first(), options.nth(1)]) expect(await contrast(row)).toBeGreaterThanOrEqual(4.5);
        await source.press("Escape");
        await source.press("Control+Home");
        await source.press("Control+ArrowRight");
        await source.press("ArrowRight");
        await source.press("F2");
        const name = page.getByRole("textbox", { name: "New name" });
        await name.fill("palette");
        await name.press("Control+Enter");
        const edits = page.getByLabel("Rename edits");
        for (const tag of ["del", "ins"]) {
            const excerpt = edits.locator(tag).filter({ hasText: /\S/ }).first();
            await expect(excerpt).toBeVisible();
            expect(await contrast(excerpt)).toBeGreaterThanOrEqual(4.5);
        }
        await name.press("Escape");
        await page.evaluate(async () => {
            const path = "/controls/app.js";
            const { editor } = (await import(path)) as typeof import("../fixtures/controls/main.ts");
            const folding = editor.view.folding;
            const length = editor.workspace.document(editor.view.documentId).buffer.length;
            folding.setRanges(folding.getSnapshot(), [{ id: "body", from: 0, to: length, collapsed: true }]);
        });
        const summary = page.locator(".st-fold-summary");
        await expect(summary).toBeVisible();
        // A repaint can retire the summary between resolving a locator and reading its computed color.
        expect(await contrast(page.locator("main"), "color", ".st-fold-summary")).toBeGreaterThanOrEqual(4.5);
        await page.goto("/comparison/");
        await page.addStyleTag({ content });
        for (const selector of [
            ".st-comparison h3",
            ".st-line-numbers span:not([data-current])",
            ".st-comparison-line-baseline",
            ".st-comparison-line-working",
            ".st-comparison-removed",
            ".st-comparison-added"
        ]) {
            const node = page.locator(selector).first();
            await expect(node).toBeVisible();
            expect(await contrast(node), selector).toBeGreaterThanOrEqual(4.5);
            if (selector.startsWith(".st-comparison-line-"))
                expect(await contrast(node, "--st-change-bar"), selector).toBeGreaterThanOrEqual(3);
        }
    }
});

test("forced colors distinguish a chosen completion, quick fix and pressed Find flag", async ({
    page,
    browserName
}) => {
    test.skip(browserName !== "chromium", "Chromium emulates the forced-colors system palette.");
    await page.emulateMedia({ forcedColors: "active" });
    await page.goto("/controls/");
    const source = page.getByRole("textbox", { name: "colors.ts" });
    async function marked(chosen: Locator, other: Locator) {
        await expect(chosen).toBeVisible();
        await expect(chosen).toHaveCSS("outline-style", "solid");
        const background = await other.evaluate((el) => getComputedStyle(el).backgroundColor);
        await expect(chosen).not.toHaveCSS("background-color", background);
    }
    await source.press("Control+Space");
    await marked(page.getByRole("option", { selected: true }), page.getByRole("option", { selected: false }).first());
    await source.press("Escape");
    await source.press("Control+.");
    await expect(page.locator(".st-code-actions [data-choice]").first()).toBeVisible();
    await source.press("ArrowDown");
    await marked(
        page.locator('.st-code-actions [data-chosen="true"]'),
        page.locator('.st-code-actions [data-chosen="false"]').first()
    );
    await source.press("Escape");
    await source.press("Control+f");
    const flag = page.getByRole("button", { name: "Match case" });
    await flag.click();
    await marked(flag, page.getByRole("button", { name: "Match whole word" }));
});

test("Replace all keeps typing in the replacement field after a click or shortcut", async ({ page }) => {
    await page.goto("/controls/");
    const source = page.getByRole("textbox", { name: "colors.ts" });
    await source.press("Control+h");
    const query = page.getByRole("textbox", { name: "Find text" });
    const replacement = page.getByRole("textbox", { name: "Replacement text" });
    const all = page.getByRole("button", { name: "Replace all", exact: true });
    await query.fill("accent");
    await query.press("Tab");
    await expect(replacement).toBeFocused();
    await replacement.press("Control+f");
    await expect(query).toBeFocused();
    await expect(replacement).toBeVisible();
    await replacement.fill("tone");
    await all.click();
    await expect(source).toHaveValue('const tone = "#5fae99";\nuse(tone);');
    await page.keyboard.type("s");
    await expect(replacement).toHaveValue("tones");
    await query.fill("tone");
    await expect(all).toBeEnabled();
    await query.press("Control+Alt+Enter");
    await expect(source).toHaveValue('const tones = "#5fae99";\nuse(tones);');
    await expect(replacement).toBeFocused();
});

test("opening Find on a multiline selection keeps the previous query", async ({ page }) => {
    await page.goto("/controls/");
    const source = page.getByRole("textbox", { name: "colors.ts" });
    const query = page.getByRole("textbox", { name: "Find text" });
    await source.press("Control+f");
    await query.fill("accent");
    await query.press("Escape");
    await source.press("Control+a");
    await source.press("Control+f");
    await expect(query).toHaveValue("accent");
});

test("Escape in Find closes it before a prepared rename", async ({ page }) => {
    await page.goto("/controls/");
    const source = page.getByRole("textbox", { name: "colors.ts" });
    await source.press("Control+Home");
    await source.press("Control+ArrowRight");
    await source.press("ArrowRight");
    await source.press("F2");
    const name = page.getByRole("textbox", { name: "New name" });
    await expect(page.getByLabel("Rename status")).toContainText("Enter to rename");
    await name.press("Control+f");
    const query = page.getByRole("textbox", { name: "Find text" });
    await expect(query).toBeFocused();
    await query.press("Escape");
    await expect(query).toBeHidden();
    await expect(source).toBeFocused();
    await expect(name).toBeVisible();
    await source.press("Escape");
    await expect(name).toBeHidden();
});

test("completion inside an argument shares the caret with signature help", async ({ page }) => {
    await page.goto("/controls/");
    const source = page.getByRole("textbox", { name: "colors.ts" });
    const signature = page.getByRole("tooltip", { name: "Signature help" });
    const list = page.locator(".st-completion");
    await expect(page.locator(".st-color-swatch").first()).toBeVisible();
    await page.addStyleTag({ content: "main { margin-top: 300px; }" });
    await source.press("Control+End");
    await source.pressSequentially(" lookup(");
    await expect(signature).toContainText("lookup");
    await source.pressSequentially("accent.");
    for (const manual of [false, true]) {
        if (manual) await source.press("Control+Space");
        await expect(list.getByRole("option").first()).toBeVisible();
        await expect(signature).toContainText("lookup");
        const row = page.locator(".st-viewport-row").filter({ hasText: "lookup(" });
        await expect
            .poll(async () => {
                const [hint, caret, choices] = await Promise.all([signature, row, list].map((el) => el.boundingBox()));
                return (
                    !!hint &&
                    !!caret &&
                    !!choices &&
                    hint.y + hint.height <= caret.y &&
                    caret.y + caret.height <= choices.y + 1
                );
            })
            .toBe(true);
        await expect(source).toBeFocused();
        await source.press("Escape");
        await expect(list).toBeHidden();
        await expect(signature).toBeVisible();
    }
    await source.press("Control+Space");
    await expect(list).toBeVisible();
    await source.press("Control+.");
    await expect(page.locator(".st-code-actions")).toBeVisible();
    await expect(list).toBeHidden();
    await expect(signature).toBeHidden();
});

test("accepting a completion keeps its visible line at the same scroll position", async ({ page }) => {
    await page.goto("/controls/");
    const source = page.getByRole("textbox", { name: "colors.ts" });
    await source.press("Control+a");
    await page.keyboard.insertText("sa\n".repeat(120));
    await source.press("Control+Home");
    const viewport = page.locator(".st-viewport");
    await viewport.evaluate((el) => {
        el.scrollTop = 700;
    });
    const row = viewport.locator('.st-viewport-row[data-line="36"]');
    await row.click({ position: { x: 5, y: 5 } });
    await source.press("End");
    await source.press("Control+Space");
    await expect(page.getByRole("option", { name: "sample", exact: true })).toBeVisible();
    const list = page.getByRole("listbox", { name: "Completions" });
    await source.press("ArrowLeft");
    await expect(list).toBeVisible();
    await source.press("ArrowRight");
    await expect(list).toHaveAttribute("aria-busy", "false");
    await expect(source).toBeFocused();
    const top = await viewport.evaluate((el) => el.scrollTop);
    expect(top).toBeGreaterThan(0);
    await source.press("Enter");
    await expect(row).toContainText("sample");
    expect(await viewport.evaluate((el) => el.scrollTop)).toBe(top);
    await page.keyboard.type("(2);");
    await expect(row).toHaveText("sample(2);");
});

test("clicking the rename status or disabled Apply keeps the next keystroke in the name field", async ({ page }) => {
    await page.goto("/controls/");
    const source = page.getByRole("textbox", { name: "colors.ts" });
    await expect(page.locator(".st-color-swatch")).toBeVisible();
    await source.press("Control+Home");
    await source.press("Control+ArrowRight");
    await source.press("ArrowRight");
    await source.press("F2");
    const dialog = page.getByRole("dialog", { name: "Rename symbol" });
    const name = dialog.getByRole("textbox", { name: "New name" });
    await name.fill("palette");
    await dialog.getByLabel("Rename status").click();
    await page.keyboard.type("s");
    await expect(name).toHaveValue("palettes");
    const apply = dialog.getByRole("button", { name: "Apply rename" });
    await expect(apply).toBeDisabled();
    await apply.click({ force: true });
    await page.keyboard.press("Control+Enter");
    const edits = dialog.getByLabel("Rename edits");
    await expect(edits).toContainText("palettes");
    await name.press("Escape");
    await expect(source).toHaveValue('const accent = "#5fae99";\nuse(accent);');
});

test("pointer inspection yields to the picker and one Escape closes it", async ({ page }) => {
    let scans = 0;
    page.on("websocket", (socket) =>
        socket.on("framesent", ({ payload }) => {
            if (JSON.parse(payload.toString()).method === "textDocument/documentColor") scans++;
        })
    );
    await page.goto("/controls/");
    const source = page.getByRole("textbox", { name: "colors.ts" });
    const row = page.locator(".st-viewport-row").first();
    const dwell = () => row.hover({ position: { x: 20, y: 5 } });
    const swatch = page.locator(".st-color-swatch");
    await expect(swatch).toBeVisible();
    await dwell();
    const hover = page.locator(".st-hover");
    await expect(hover).toContainText("Fixture");
    await swatch.click();
    const dialog = page.getByRole("dialog", { name: "Color picker" });
    await expect(dialog.locator("li").first()).toBeVisible();
    await page.clock.install();
    await dwell();
    await page.clock.runFor(1200);
    await expect(hover).toBeHidden();
    await dialog.locator("li").first().click();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(source).toBeFocused();
    await expect(source).toHaveValue('const accent = "#5fae99";\nuse(accent);');
    await swatch.click();
    const alpha = dialog.getByRole("spinbutton", { name: "Opacity (%)" });
    await expect(dialog.locator("ins").first()).toBeVisible();
    expect(scans).toBe(1);
    await alpha.fill("50");
    await expect(source).toHaveValue('const accent = "#5fae99";\nuse(accent);');
    await alpha.press("Tab");
    await page.clock.runFor(200);
    await expect(dialog.locator("ins").last()).toContainText("0.5");
    await dialog.getByRole("button", { name: "Apply color" }).click();
    await expect(source).toHaveValue('// color presentation\nconst accent = "rgba(95, 174, 153, 0.5)";\nuse(accent);');
    await expect(dialog).toBeHidden();
    await source.press("ControlOrMeta+z");
    await expect(source).toHaveValue('const accent = "#5fae99";\nuse(accent);');
});

test("hover actions use the inspected position and expire with the card", async ({ page }) => {
    await page.routeWebSocket("**/lsp-fixture", (client) => {
        const server = client.connectToServer();
        const range = { start: { line: 0, character: 6 }, end: { line: 0, character: 12 } };
        server.onMessage((packet) => {
            const message = JSON.parse(packet.toString());
            if (message.method === "textDocument/publishDiagnostics") {
                message.params.diagnostics = [{ range, message: "Check this declaration." }];
                client.send(JSON.stringify(message));
            } else client.send(packet);
        });
        client.onMessage((packet) => {
            const request = JSON.parse(packet.toString());
            if (request.method === "textDocument/hover" && request.params.position.character === 18) {
                client.send(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: null }));
            } else if (request.method === "textDocument/documentLink") {
                client.send(
                    JSON.stringify({ jsonrpc: "2.0", id: request.id, result: [{ range, target: "file:///guide" }] })
                );
            } else server.send(packet);
        });
    });
    await page.goto("/controls/");
    const source = page.getByRole("textbox", { name: "colors.ts" });
    await expect(page.locator(".st-color-swatch")).toBeVisible();
    async function inspect(offset: number) {
        await page.evaluate(async (offset) => {
            const path = "/controls/app.js";
            const { editor } = (await import(path)) as typeof import("../fixtures/controls/main.ts");
            editor.reveal(
                { revision: editor.view.getSnapshot().revision, from: offset, to: offset },
                { select: true, focus: true }
            );
            editor.commands.run("hover.inspect");
        }, offset);
    }
    const card = page.locator(".st-hover");
    await inspect(2);
    await expect(card).toContainText("Fixture");
    await expect(card.getByRole("button", { name: "Code actions" })).toHaveCount(0);
    await inspect(18);
    const old = await card.getByRole("button", { name: "Edit color" }).elementHandle();
    const root = page.locator(".st-editor");
    await page.evaluate(async () => {
        const path = "/controls/app.js";
        const { editor } = (await import(path)) as typeof import("../fixtures/controls/main.ts");
        editor.reveal({ revision: editor.view.getSnapshot().revision, from: 3, to: 3 }, { select: true });
    });
    await expect(card).toBeHidden();
    await inspect(18);
    await card.getByRole("button", { name: "Edit color" }).click();
    await expect(card).toBeHidden();
    await expect(page.getByRole("dialog", { name: "Color picker" })).toBeVisible();
    await page.keyboard.press("Escape");
    await inspect(6);
    await old!.evaluate((button) => (button as HTMLButtonElement).click());
    await expect(page.getByRole("dialog", { name: "Color picker" })).toBeHidden();
    await old!.dispose();
    await card.getByRole("button", { name: "Open link" }).click();
    await expect(root).toHaveAttribute("data-opened-link", "file:///guide");
    await card.getByRole("button", { name: "Code actions" }).click();
    await expect(page.getByRole("region", { name: "Quick fixes" })).toBeVisible();
    await expect(card).toBeHidden();
    await source.press("Escape");
    const runAt = (id: string, at: number) =>
        page.evaluate(
            async ({ command, offset }) => {
                const path = "/controls/app.js";
                const { editor } = (await import(path)) as typeof import("../fixtures/controls/main.ts");
                editor.reveal(
                    { revision: editor.view.getSnapshot().revision, from: offset, to: offset },
                    { select: true, focus: true }
                );
                delete editor.element.dataset.openedLink;
                if (!editor.commands.get(command)?.enabled) return false;
                editor.commands.run(command);
                return true;
            },
            { command: id, offset: at }
        );
    expect(await runAt("links.open", 6)).toBe(true);
    await expect(root).toHaveAttribute("data-opened-link", "file:///guide");
    expect(await runAt("colors.edit", 6)).toBe(false);
    expect(await runAt("colors.edit", 18)).toBe(true);
    await expect(page.getByRole("dialog", { name: "Color picker" })).toBeVisible();
});

test("several definitions offer a choice and a single reference opens directly", async ({ page, browserName }) => {
    if (browserName === "chromium") await page.emulateMedia({ forcedColors: "active" });
    await page.routeWebSocket("**/lsp-fixture", (client) => {
        const server = client.connectToServer();
        client.onMessage((packet) => {
            const request = JSON.parse(packet.toString());
            if (!["textDocument/definition", "textDocument/references"].includes(request.method))
                return server.send(packet);
            const location = (line: number, character: number) => ({
                uri: request.params.textDocument.uri,
                range: { start: { line, character }, end: { line, character: character + 6 } }
            });
            const result = [location(0, 6)];
            if (request.method === "textDocument/definition") result.push(location(1, 4));
            client.send(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
        });
    });
    await page.goto("/controls/");
    await expect(page.locator(".st-color-swatch")).toBeVisible();
    const source = page.getByRole("textbox", { name: "colors.ts" });
    await source.press("F12");
    const list = page.getByRole("region", { name: "Symbol locations" });
    await expect(list.getByRole("option")).toHaveCount(2);
    await expect(list.getByRole("option").first()).toHaveText(/^colors\.ts/);
    if (browserName === "chromium") {
        const selected = list.getByRole("option", { selected: true });
        await expect(selected.locator("code")).toHaveCSS(
            "color",
            await selected.evaluate((el) => getComputedStyle(el).color)
        );
    }
    await source.press("ArrowDown");
    await source.press("Enter");
    const last = (await source.inputValue()).lastIndexOf("accent");
    const selection = () => source.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd]);
    await expect.poll(selection).toEqual([last, last]);
    await source.press("Shift+F12");
    await expect.poll(selection).toEqual([6, 6]);
    await expect(list).toBeHidden();
});

test("clicking an allowed command action runs it once", async ({ page }) => {
    const executed: string[] = [];
    page.on("websocket", (socket) =>
        socket.on("framesent", (frame) => {
            const request = JSON.parse(frame.payload.toString());
            if (request.method === "workspace/executeCommand") executed.push(request.params.command);
        })
    );
    await page.goto("/controls/");
    await expect(page.locator(".st-color-swatch")).toBeVisible();
    const source = page.getByRole("textbox", { name: "colors.ts" });
    await source.press("Control+.");
    const panel = page.getByRole("region", { name: "Quick fixes" });
    const action = panel.getByRole("button", { name: "Provider status command", exact: true });
    await expect(action).toBeEnabled();
    expect(executed).toEqual([]);
    await action.click();
    await expect(panel).toBeHidden();
    await expect(page.locator(".st-control-notice")).toHaveText("Command completed.");
    expect(executed).toEqual(["fixture.status"]);
    await source.press("Control+End");
    await source.press("Enter");
    await expect(source).toHaveValue('const accent = "#5fae99";\nuse(accent);\n');
});

test("empty, pending and failed language requests leave Enter with the editor", async ({ page }) => {
    let mode = "empty";
    await page.routeWebSocket("**/lsp-fixture", (client) => {
        const server = client.connectToServer();
        client.onMessage((packet) => {
            const request = JSON.parse(packet.toString());
            if (
                ["textDocument/codeAction", "textDocument/definition", "textDocument/references"].includes(
                    request.method
                )
            ) {
                if (mode !== "pending")
                    client.send(
                        JSON.stringify({
                            jsonrpc: "2.0",
                            id: request.id,
                            ...(mode === "empty"
                                ? { result: [] }
                                : { error: { code: -32001, message: "Provider offline" } })
                        })
                    );
            } else server.send(packet);
        });
    });
    await page.goto("/controls/");
    await expect(page.locator(".st-color-swatch")).toBeVisible();
    const source = page.getByRole("textbox", { name: "colors.ts" });
    await source.press("Control+End");
    for (const [key, message] of [
        ["Control+.", /no .*actions/i],
        ["F12", /no definition/i],
        ["Shift+F12", /no references/i]
    ] as const) {
        await source.press(key);
        await expect(page.locator(".st-control-notice")).toHaveText(message);
        await expect(page.locator(".st-navigation, .st-code-actions").filter({ visible: true })).toHaveCount(0);
        await page.keyboard.press("Enter");
    }
    await expect(source).toHaveValue('const accent = "#5fae99";\nuse(accent);\n\n\n');
    for (mode of ["pending", "failed"]) {
        for (const [key, panel] of [
            ["F12", ".st-navigation"],
            ["Control+.", ".st-code-actions"]
        ]) {
            await source.press(key!);
            if (mode === "pending") await expect(page.locator(panel!)).toBeVisible();
            else await expect(page.locator(".st-control-notice")).toHaveText("Provider offline");
            const before = await source.inputValue();
            await source.press("Enter");
            await expect(source).toHaveValue(before + "\n");
            await expect(page.locator(panel!)).toBeHidden();
        }
    }
});
