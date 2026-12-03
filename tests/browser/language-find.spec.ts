import { copySelection, holdRegexReply } from "../helpers/find-page.ts";
import { ready, test, expect, expectPanelKeyReserved } from "./fixtures.ts";
import type { Page } from "@playwright/test";
const snapshot = (page: Page) => page.evaluate(() => window.editingFixture.snapshot());

async function found(page: Page, count: number) {
    await expect
        .poll(async () => {
            const s = (await snapshot(page)).find;
            return s?.status === "ready" ? s.count : -1;
        })
        .toBe(count);
}
async function openFind(page: Page, replace = false) {
    await page.getByRole("textbox", { name: "Primary source" }).press(replace ? "ControlOrMeta+h" : "ControlOrMeta+f");
    return page.getByRole("textbox", { name: "Find text", exact: true });
}
test.beforeEach(async ({ page }) => {
    await page.goto("/editing/");
    await ready(page);
});

test("Alt+L scopes the Find bar, paints captured text and releases it on close or pane switch", async ({ page }) => {
    await page.evaluate(() => {
        window.editingFixture.setText("abc abc abc");
        window.editingFixture.find.attach(window.editingFixture.editors.secondary);
        window.editingFixture.selections([
            { anchor: 3, head: 0 },
            { anchor: 8, head: 11 }
        ]);
    });
    const query = await openFind(page);
    const toggle = page.getByRole("button", { name: "In selection" });
    await query.press("Alt+l");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await found(page, 2);
    await expect(page.locator("#primary .st-search-scope")).toHaveCount(2);
    await query.press("Enter");
    await query.press("Escape");
    await expect(page.locator("#primary .st-search-scope")).toHaveCount(0);
    await openFind(page);
    await found(page, 3);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("textbox", { name: "Secondary source" }).focus();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await found(page, 3);
});

test("Find keeps visible results stationary and reveals distant, folded and wrapped matches", async ({ page }) => {
    await page.evaluate(() => {
        const lines = Array<string>(100000).fill("text");
        lines[50000] = "match here";
        lines[50001] = "next match";
        lines[90000] = "fold";
        lines[90001] = "x".repeat(800) + "match then match";
        const text = lines.join("\n"),
            f = window.editingFixture;
        f.setText(text);
        f.folds([
            {
                id: "far",
                from: text.indexOf("fold"),
                to: text.indexOf("match", text.indexOf("fold")) + 5,
                collapsed: true
            }
        ]);
        f.select("primary", { anchor: 250000, head: 250000 });
    });
    await ready(page);
    const viewport = page.locator("#primary .st-viewport"),
        field = await openFind(page);
    await viewport.evaluate((root) => {
        root.scrollTop = 49996 * parseFloat(getComputedStyle(root).lineHeight);
    });
    await expect(viewport.locator('[data-line="50000"]')).toBeInViewport();
    await field.fill("match");
    await found(page, 4);
    const position = () => viewport.evaluate((root) => [root.scrollTop, root.scrollLeft]);
    const original = await position();
    const jump = async (direction: "Next" | "Previous", line: number) => {
        await page.getByRole("button", { name: direction + " match", exact: true }).click();
        await ready(page);
        const selected = viewport.locator(`[data-line="${line}"] .st-viewport-selected`).first();
        await expect(selected).toHaveText("match");
        expect(
            await selected.evaluate((node) => {
                const root = node.closest(".st-viewport")!,
                    rect = node.getBoundingClientRect(),
                    box = root.getBoundingClientRect();
                const gutter = root.querySelector(".st-viewport-gutter")!.getBoundingClientRect();
                return (
                    rect.left >= gutter.right - 1 &&
                    rect.right <= box.left + root.clientLeft + root.clientWidth + 1 &&
                    rect.top >= box.top - 1 &&
                    rect.bottom <= box.top + root.clientTop + root.clientHeight + 1
                );
            })
        ).toBe(true);
    };
    await jump("Next", 50001);
    expect(await position()).toEqual(original);
    await jump("Previous", 50000);
    expect(await position()).toEqual(original);
    await jump("Previous", 90001);
    expect((await position())[1]).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.editingFixture.folding().index.collapsedCount)).toBe(0);
    const far = await position();
    await jump("Previous", 90001);
    expect(await position()).toEqual(far);
    await jump("Next", 90001);
    expect(await position()).toEqual(far);
    await jump("Next", 50000);
});

test("literal find paints a zero-width space without widening the matched text", async ({ page }) => {
    await page.evaluate(() => window.editingFixture.setText("a\u200bb"));
    await ready(page);
    await page.addStyleTag({ content: "#primary { --st-search-current-border: rgb(255, 0, 213); }" });
    const field = await openFind(page);
    await field.fill("\u200b");
    await found(page, 1);
    await page.getByRole("button", { name: "Next match", exact: true }).click();
    const match = page.locator("#primary .st-search-match");
    await expect(match).toHaveText("\u200b");
    await ready(page);
    expect((await snapshot(page)).primary.selection).toMatchObject({ anchor: 1, head: 2 });
    const box = await match.boundingBox();
    expect(box!.width).toBeLessThan(1);
    const image = await page.screenshot({
        clip: { x: Math.floor(box!.x) - 1, y: Math.ceil(box!.y), width: 5, height: Math.floor(box!.height) }
    });
    const painted = await page.evaluate(async (png) => {
        const image = new Image();
        image.src = "data:image/png;base64," + png;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(image, 0, 0);
        const rgba = ctx.getImageData(0, 0, image.width, image.height).data;
        return rgba.filter((r, i) => i % 4 === 0 && r === 255 && rgba[i + 1] === 0 && rgba[i + 2] === 213).length;
    }, image.toString("base64"));
    expect(painted).toBeGreaterThan(4);
});

test("literal find wraps Unicode ranges and replacement is one shared undoable transaction", async ({ page }) => {
    const text = "😀 const saMORE = 123; // TODO\r\nconst saMORE = 2;";
    await page.evaluate((text) => window.editingFixture.setText(text), text);
    await ready(page);
    await (await openFind(page, true)).fill("saMORE");
    await found(page, 2);
    await expect(page.locator("#primary .st-search-match")).toHaveCount(2);
    await page.getByRole("button", { name: "Previous match", exact: true }).click();
    expect((await snapshot(page)).primary.selection.anchor).toBe(text.lastIndexOf("saMORE"));
    await page.getByRole("button", { name: "Next match", exact: true }).click();
    expect((await snapshot(page)).primary.selection).toMatchObject({
        anchor: text.indexOf("saMORE"),
        head: text.indexOf("saMORE") + 6
    });
    await page.getByRole("textbox", { name: "Replacement text", exact: true }).fill("$&");
    const depth = (await snapshot(page)).history!.undoDepth;
    await page.getByRole("button", { name: "Replace all", exact: true }).click();
    await found(page, 0);
    await ready(page);
    const expected = text.split("saMORE").join("$&");
    expect(
        await page.evaluate((length) => window.editingFixture.range(0, length), (await snapshot(page)).document!.length)
    ).toBe(expected);
    expect((await snapshot(page)).history!.undoDepth).toBe(depth + 1);
    await page.getByRole("textbox", { name: "Secondary source" }).press("ControlOrMeta+z");
    await found(page, 2);
    expect(await page.evaluate((length) => window.editingFixture.range(0, length), text.length)).toBe(text);
    await page.getByRole("button", { name: "Next match", exact: true }).click();
    await page.getByRole("textbox", { name: "Replacement text", exact: true }).fill("sample");
    await page.getByRole("button", { name: "Replace", exact: true }).click();
    await found(page, 1);
});

test("visible search highlights follow scrolling, equal-count queries and edits beyond 200 matches", async ({
    page
}) => {
    const text = Array.from({ length: 400 }, (_, i) => `const needle_${i} = needle_${i};`).join("\n");
    await page.evaluate((text) => window.editingFixture.setText(text), text);
    await ready(page);
    const query = await openFind(page),
        input = page.getByRole("textbox", { name: "Primary source", exact: true });
    const highlights = page.locator("#primary .st-search-match");
    await query.fill("needle");
    await found(page, 800);
    await expect.poll(() => highlights.count()).toBeGreaterThan(0);
    await input.press("Control+End");
    await ready(page);
    await expect(page.locator("#primary")).toContainText("needle_399");
    await expect.poll(() => highlights.count()).toBeGreaterThan(0);
    await expect.poll(() => highlights.allTextContents()).toContain("needle");
    await query.fill("_399");
    await found(page, 2);
    await expect(highlights).toHaveCount(2);
    await query.fill("_398");
    await found(page, 2);
    await expect(highlights).toHaveText(["_398", "_398"]);
    await query.fill("needle");
    await found(page, 800);
    await input.press("Control+End");
    await input.press("Home");
    await input.press("Shift+End");
    await input.press("Backspace");
    await found(page, 798);
    await ready(page);
    await expect.poll(() => highlights.count()).toBeGreaterThan(0);
    await input.press("ControlOrMeta+z");
    await found(page, 800);
    await ready(page);
    await expect(page.locator("#primary")).toContainText("needle_399");
    await expect.poll(() => highlights.count()).toBeGreaterThan(0);
    await query.fill("absent");
    await found(page, 0);
    await expect(highlights).toHaveCount(0);
});

test("replacing 10,000 matches honors read-only changes and shares one undo across panes", async ({ page }) => {
    const query = await openFind(page, true);
    await query.fill("const");
    await found(page, 10_000);
    const all = page.getByRole("button", { name: "Replace all", exact: true });
    await page.getByRole("textbox", { name: "Replacement text" }).fill("let");
    await page.evaluate(() => window.editingFixture.readOnly(true));
    await expect(all).toBeDisabled();
    await page.evaluate(() => window.editingFixture.readOnly(false));
    const before = await snapshot(page);
    await all.click();
    await found(page, 0);
    expect((await snapshot(page)).document).toMatchObject({ revision: before.document!.revision + 1, length: 220_000 });
    expect((await snapshot(page)).history!.undoDepth).toBe(before.history!.undoDepth + 1);
    expect(await page.evaluate(() => window.editingFixture.range(0, 22))).toBe("let sample = 1234567;\n");
    await page.getByRole("textbox", { name: "Secondary source" }).press("ControlOrMeta+z");
    await found(page, 10_000);
    expect((await snapshot(page)).document!.length).toBe(240_000);
});

test("visible highlighting reuses unchanged lines and native glyph selection survives token spans", async ({
    page
}) => {
    const before = (await snapshot(page)).presentation;
    await page.evaluate(() => window.editingFixture.focus("primary"));
    await page.keyboard.type("z");
    await ready(page);
    const after = (await snapshot(page)).presentation;
    expect(after.primary.lexedLines - before.primary.lexedLines).toBe(1);
    expect(after.secondary.lexedLines - before.secondary.lexedLines).toBe(1);
    expect(after.primary.cachedLines).toBeLessThanOrEqual(128);
    await page.evaluate(() => window.editingFixture.setText("😀 const saMORE = 123; // TODO"));
    await ready(page);
    for (const [className, text] of [
        ["keyword", "const"],
        ["number", "123"],
        ["comment", "// TODO"]
    ])
        await expect(page.locator(`#primary .st-token-${className}`)).toHaveText(text!);
    const colors = await Promise.all(
        ["keyword", "number", "comment"].map((kind) =>
            page.locator(`#primary .st-token-${kind}`).evaluate((node) => getComputedStyle(node).color)
        )
    );
    expect(new Set(colors).size).toBe(3);
    const point = await page.evaluate(() => window.editingFixture.coords(9)!);
    await page.mouse.click(point.left, point.top + point.height / 2);
    expect((await snapshot(page)).primary.selection.head).toBe(9);
    await page.keyboard.press("End");
    await page.keyboard.type("x");
    await ready(page);
    await expect(page.locator("#primary .st-token-comment")).toHaveText("// TODOx");
    expect(page.workers()).toEqual([]);
});

const sample = 'import { calculateTotal } from "./pricing";\nquantity: 2\nquantity: 4\nquantity * quantity;';
async function seedFind(page: Page, text: string) {
    await page.evaluate((text) => window.editingFixture.setText(text), text);
    await ready(page);
}

test("Find toggles regex on the existing query and replaces captured groups in one undo", async ({ page }) => {
    await seedFind(page, sample);
    const query = page.getByRole("textbox", { name: "Find text" }),
        mode = page.getByRole("button", { name: "Use regular expression" });
    const status = page.locator(".st-find-status"),
        replaceAll = page.getByRole("button", { name: "Replace all" });
    const previous = page.getByRole("button", { name: "Previous match", exact: true }),
        next = page.getByRole("button", { name: "Next match", exact: true });
    const source = page.getByRole("textbox", { name: "Primary source", exact: true }),
        pattern = String.raw`quantity:\s*(\d+)`;
    await source.press("Control+f");
    await query.fill(pattern);
    await expect(mode).toHaveAttribute("aria-pressed", "false");
    await expect(status).toHaveText("No matches");
    await expect(previous).toBeDisabled();
    await expect(next).toBeDisabled();
    await mode.press("Enter");
    await expect(mode).toHaveAttribute("aria-pressed", "true");
    await expect(query).toBeFocused();
    await expect(status).toHaveText("2 matches");
    await expect(previous).toBeEnabled();
    await expect(next).toBeEnabled();
    await expect(
        page.locator("#primary .st-viewport-row").filter({ has: page.locator(".st-search-match") })
    ).toHaveCount(2);
    const selected = () =>
        source.evaluate((node) => {
            const input = node as HTMLTextAreaElement;
            return input.value.slice(input.selectionStart, input.selectionEnd);
        });
    await page.keyboard.press("Enter");
    await expect.poll(selected).toBe("quantity: 2");
    await expect(query).toBeFocused();
    await expect(status).toHaveText("1 of 2");
    await query.dispatchEvent("keydown", { key: "Enter", repeat: true });
    await expect(status).toHaveText("1 of 2");
    await page.keyboard.press("Shift+Enter");
    await expect.poll(selected).toBe("quantity: 4");
    await expect(query).toBeFocused();
    await expect(status).toHaveText("2 of 2 · Wrapped to end");
    await query.press("Enter");
    await expect(status).toHaveText("1 of 2 · Wrapped to start");
    await page.locator(".st-replace-toggle").click();
    const close = page.locator(".st-find-close");
    const closeBefore = await close.boundingBox();
    await query.fill("(");
    await expect(status).toHaveText(/^Invalid regular expression: .*(group|parenthe|missing \))/i);
    await expect(query).toHaveAttribute("aria-invalid", "true");
    expect(await close.boundingBox()).toEqual(closeBefore);
    await status.click();
    await expect(query).toBeFocused();
    await expect(page.locator(".st-replace-current")).toBeDisabled();
    await expect(replaceAll).toBeDisabled();
    await expect(replaceAll).toHaveAttribute("title", /Invalid regular expression/);
    await expect(next).toBeDisabled();
    await expect(previous).toBeDisabled();
    await query.press("Enter");
    expect(await selected()).toBe("quantity: 2");
    await expect(query).toBeFocused();
    await query.fill(pattern);
    await expect(replaceAll).toBeEnabled();
    await expect(query).toHaveAttribute("aria-invalid", "false");
    await page.getByRole("textbox", { name: "Replacement text" }).fill("quantity: $1 + 1");
    await replaceAll.click();
    await expect(page.locator("#primary")).toContainText("quantity: 4 + 1");
    await source.press("Control+z");
    await expect(source).not.toHaveValue(/ \+ 1/);
    await expect(source).toHaveValue(sample);
    await mode.click();
    await expect(status).toHaveText("No matches");
    await query.fill("");
    await expect(status).toBeEmpty();
    await expect(next).toBeDisabled();
    await expect(previous).toBeDisabled();
    await query.press("Escape");
    const input = source;
    await input.press("Control+Home");
    await input.press("Shift+End");
    await input.press("Control+f");
    const firstLine = 'import { calculateTotal } from "./pricing";';
    await expect(query).toHaveValue(firstLine);
    await expect(query).toBeFocused();
    await mode.click();
    await query.press("Escape");
    await input.press("Control+f");
    await expect(query).toHaveValue('import \\{ calculateTotal \\} from "\\./pricing";');
    await expect(status).toHaveText("1 of 1");
    await query.press("Escape");
    await input.press("End");
    await input.press("Control+f");
    await expect(query).toHaveValue('import \\{ calculateTotal \\} from "\\./pricing";');
});

test("clicking Replace keeps the next keystroke in the Find bar", async ({ page }) => {
    await seedFind(page, sample);
    const source = page.locator("#primary textarea"),
        query = page.locator(".st-find-query"),
        replacement = page.locator(".st-replacement");
    const status = page.locator(".st-find-status");
    await source.press("Control+Home");
    await source.press("Control+f");
    await page.locator(".st-find-regex").click();
    await query.fill(String.raw`quant\w+`);
    await expect(status).toHaveText("1 of 4");
    await page.locator(".st-find-next").click();
    await expect(query).toBeFocused();
    await page.locator(".st-replace-toggle").click();
    await expect(replacement).toBeFocused();
    await page.keyboard.type("qty");
    await page.locator(".st-replace-current").click();
    await expect(status).toContainText("2 of 3");
    await expect(replacement).toBeFocused();
    await page.keyboard.press("F3");
    await expect(status).toHaveText("3 of 3");
    await page.locator(".st-find-previous").click();
    await expect(replacement).toBeFocused();
    await page.keyboard.type("X");
    await expect(replacement).toHaveValue("qtyX");
    await page.keyboard.press("Escape");
    await expect(query).toBeHidden();
    await expect(source).toBeFocused();
});

test("clearing Find returns to the caret and Escape keeps typing at the previewed match", async ({ page }) => {
    await seedFind(page, "type Zone = string;\n" + "// row\n".repeat(80) + "console.log(quote.name);");
    const source = page.getByRole("textbox", { name: "Primary source", exact: true });
    const query = page.locator(".st-find-query"),
        rows = page.locator("#primary .st-viewport-row");
    const first = rows.filter({ hasText: "type Zone" }),
        match = rows.filter({ hasText: "console.log" });
    await source.press("Control+Home");
    await source.press("Control+f");
    await query.fill("console");
    await expect(match).toBeInViewport();
    await expect(first).not.toBeInViewport();
    await query.fill("");
    await expect(first).toBeInViewport();
    await expect(query).toBeFocused();
    await query.fill("console");
    await expect(match).toBeInViewport();
    await query.press("Escape");
    await expect(source).toBeFocused();
    await page.keyboard.type("logger");
    await expect(rows.filter({ hasText: "logger.log" })).toBeInViewport();
    await source.press("Control+z");
    await expect(match).toBeInViewport();
    await source.press("Control+f");
    await query.fill("conso");
    await query.press("Enter");
    await expect.poll(() => copySelection(source)).toBe("conso");
    await query.press("End");
    await query.pressSequentially("le.log");
    await expect.poll(() => copySelection(source)).toBe("console.log");
    await expect(query).toBeFocused();
    await query.press("Escape");
    await page.keyboard.type("report");
    await expect(rows.filter({ hasText: "report(quote.name" })).toBeInViewport();
});

test("closed Find repeats a finished regex and repaints it on reopen without another lookup", async ({ page }) => {
    const gate = await holdRegexReply(page);
    await page.reload();
    await ready(page);
    await gate.setHolding(false);
    const source = page.getByRole("textbox", { name: "Primary source", exact: true });
    const query = page.locator(".st-find-query"),
        marks = page.locator("#primary .st-search-match");
    await source.press("Control+a");
    await page.keyboard.insertText("// start red one red");
    await source.press("Control+Home");
    await source.press("Control+f");
    await page.locator(".st-find-regex").click();
    await query.fill("red");
    await expect(marks).toHaveCount(2);
    await expect(page.locator(".st-find-status")).toHaveText("1 of 2");
    await query.press("Escape");
    await gate.setHolding(true);
    await source.press("F3");
    await expect(page.locator(".st-find-status")).toHaveText("2 of 2");
    await expect(query).toBeHidden();
    await expect(marks).toHaveCount(0);
    await source.press("Control+f");
    await expect(marks).toHaveCount(2);
    expect(await gate.waiting()).toBe(0);
    await query.press("Escape");
    await source.press("Control+End");
    await page.keyboard.insertText("\n// red");
    await source.press("F3");
    await expect.poll(gate.waiting).toBe(1);
    await gate.release();
    await expect(page.locator(".st-find-status")).toContainText("of 3");
    await expect(marks).toHaveCount(0);
});

test("typing with Find open keeps unaffected highlights and the count on screen", async ({ page }) => {
    for (const count of [10, 1201]) {
        const query = "sharedValue",
            rowText = "const use5 =";
        await seedFind(page, Array.from({ length: count }, (_, i) => `const use${i} = sharedValue;`).join("\n"));
        await openFind(page);
        await page.locator(".st-find-query").fill(query);
        await expect(page.locator(".st-find-status")).toHaveText(new RegExp(`^(1 of ${count}|${count} matches)$`));
        const editor = page.locator("#primary"),
            row = editor.locator(".st-viewport-row").filter({ hasText: rowText }).first();
        await row.click({ position: { x: 30, y: 8 } });
        await page.keyboard.press("Home");
        const before = await editor.locator(".st-search-match").count();
        expect(before).toBeGreaterThan(1);
        for (const key of ["a", "b", "c"]) {
            const paint = await page.evaluateHandle(() => ({
                result: new Promise<{ marks: number; status: string }[]>((resolve) => {
                    document.addEventListener(
                        "beforeinput",
                        () => {
                            const snapshot = () => ({
                                marks: document.querySelectorAll("#primary .st-search-match").length,
                                status: document.querySelector(".st-find-status")!.textContent!
                            });
                            requestAnimationFrame(() => {
                                const first = snapshot();
                                requestAnimationFrame(() => resolve([first, snapshot()]));
                            });
                        },
                        { once: true, capture: true }
                    );
                })
            }));
            await page.keyboard.type(key);
            expect(await paint.evaluate((value) => value.result)).toEqual(
                Array(2).fill({ marks: before, status: `${count} matches` })
            );
            await paint.dispose();
        }
        await expect(editor).toContainText("abc");
    }
});

test("multiline Find and Replace preserves line breaks, regex captures and one-step Undo", async ({ page }) => {
    const source = page.getByRole("textbox", { name: "Primary source", exact: true });
    const original = "start\nitem 2\nend\nstart\nitem 4\nend";
    const raw = original.replaceAll("\n", "\r\n");
    await seedFind(page, raw);
    await expect(source).toHaveValue(original);
    await source.press("Control+a");
    expect(await copySelection(source)).toBe(raw);
    await source.press("Control+Home");
    const query = page.locator(".st-find-query"),
        status = page.locator(".st-find-status"),
        replacement = page.locator(".st-replacement");
    await source.press("Shift+End");
    await source.press("Control+f");
    await expect(query).toBeFocused();
    await expect(query).toHaveValue("start");
    await expect(status).toHaveText(/(of 2|2 matches)$/);
    await expect(page.locator("#primary .st-search-match").first()).toHaveText("start");
    await query.press("Control+a");
    await page.keyboard.insertText("item 4\nend");
    await expect(query).toHaveValue("item 4\nend");
    await expect(status).toHaveText("1 of 1");
    await query.press("Enter");
    await expect(query).toBeFocused();
    await query.press("Control+h");
    await expect(replacement).toBeFocused();
    await expect(query).toHaveValue("item 4\nend");
    await replacement.fill("lastREMOVE");
    await replacement.evaluate((node) => (node as HTMLTextAreaElement).setSelectionRange(4, 10));
    await replacement.press("Control+Enter");
    await replacement.dispatchEvent("keydown", { key: "Enter", ctrlKey: true, repeat: true });
    await page.keyboard.insertText("line");
    await expect(replacement).toHaveValue("last\nline");
    await expectPanelKeyReserved(replacement, "Enter");
    await replacement.dispatchEvent("keydown", { key: "Enter", repeat: true });
    await expect(source).toHaveValue(original);
    await expect(replacement).toHaveValue("last\nline");
    await replacement.press("Enter");
    await expect(source).toHaveValue("start\nitem 2\nend\nstart\nlast\nline");
    const replace = page.locator(".st-replace-current");
    await expect(replace).toBeDisabled();
    await replace.click({ force: true });
    await expect(replacement).toBeFocused();
    await page.keyboard.type("!");
    await expect(replacement).toHaveValue("last\nline!");
    await page.keyboard.press("Escape");
    await source.press("Control+z");
    await expect(source).toHaveValue(original);
    await source.press("Control+h");
    await page.locator(".st-find-regex").click();
    await query.fill("start\\r?\nitem (\\d)\\r?\nend");
    await expect(status).toHaveText(/2 matches|of 2/);
    await replacement.fill("$1\\nnext\\\\n");
    await page.locator(".st-replace-all").click();
    await expect(source).toHaveValue("2\nnext\\n\n4\nnext\\n");
    await source.press("Control+z");
    await expect(source).toHaveValue(original);
    await source.press("Control+a");
    expect(await copySelection(source)).toBe(raw);
});
