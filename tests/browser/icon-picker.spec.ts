import { expect, expectPanelKeyReserved, test } from "./fixtures.ts";
import type { Page } from "@playwright/test";

async function setup(page: Page, text = "circle:i0", count = 500, readOnly = false) {
    await page.goto("/controls/");
    return page.evaluateHandle(
        async (args) => {
            const path = "/controls/app.js";
            const { mountCatalog } = (await import(path)) as typeof import("../fixtures/controls/main.ts");
            document.querySelector("main")!.hidden = true;
            return mountCatalog(args.text, args.count, args.readOnly);
        },
        { text, count, readOnly }
    );
}

test("a marker preview changes just one field on confirmation and returns focus", async ({ page }) => {
    const fixture = await setup(page);
    const marks = page.locator("#first .st-value-mark");
    await expect(marks).toHaveCount(2);
    await expect(marks.first().locator("canvas")).toHaveAttribute("data-key", "circle:i0");
    expect(await page.locator("#first .st-viewport-row").first().textContent()).toBe("circle:i0");
    expect(await fixture.evaluate((f) => f.stats.lists)).toBe(0);
    await marks.first().click();
    const search = page.getByRole("searchbox");
    await expect(search).toBeFocused();
    await expectPanelKeyReserved(search, "Enter");
    const square = page.getByRole("button", { name: "square" });
    await expect(square.locator("canvas")).toHaveAttribute("data-key", "square:i0");
    const grid = page.locator(".icon-grid");
    expect(
        await grid.evaluate((node) => {
            const last = node.querySelector<HTMLButtonElement>("button:last-child")!;
            return node.clientHeight - last.offsetTop - last.offsetHeight;
        })
    ).toBe(0);
    await square.click();
    await expect(square).toHaveAttribute("aria-pressed", "true");
    expect(await fixture.evaluate((f) => f.text())).toBe("circle:i0");
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByRole("textbox", { name: "first" })).toBeFocused();
    expect(await fixture.evaluate((f) => f.text())).toBe("square:i0");
    await expect(page.locator("#second .st-value-mark canvas").last()).toHaveAttribute("data-key", "square:i0");
    await page.keyboard.press("Control+z");
    expect(await fixture.evaluate((f) => f.text())).toBe("circle:i0");
    await marks.last().click();
    await expect(grid.locator("button").first()).toBeVisible();
    expect(await grid.evaluate((node) => node.clientHeight % node.querySelector("button")!.offsetHeight)).toBe(0);
    await search.fill("I42");
    await expect(page.locator(".icon-grid canvas").first()).toHaveAttribute("data-key", "circle:i42");
    await search.press("Escape");
    await expect(page.getByRole("textbox", { name: "first" })).toBeFocused();
    expect(await fixture.evaluate((f) => f.text())).toBe("circle:i0");
});

test("keyboard lookup handles missing, partial and unrecognized values without previews", async ({ page }) => {
    const fixture = await setup(page, "circle:\ncircle:i\ncircle:missing");
    await expect(page.locator(".st-value-mark")).toHaveCount(0);
    for (const line of [0, 1, 2]) {
        await fixture.evaluate(({ first }, line) => {
            first.editor.reveal({ line, column: 7 }, { focus: true, select: true });
            // Open immediately after reveal, while the viewport may need a second paint.
            if (line === 1) first.editor.commands.run("icons.pick");
        }, line);
        if (line !== 1) await page.keyboard.press("Alt+i");
        const search = page.getByRole("searchbox");
        await expect(search).toBeFocused();
        await search.fill("unknown");
        await expect(page.getByRole("button", { name: "Apply" })).toBeDisabled();
        await search.fill("I3");
        await search.press("ArrowRight");
        await search.press("Enter");
        expect(await fixture.evaluate((f, line) => f.second.editor.document().buffer.line(line).text, line)).toBe(
            "circle:i30"
        );
    }
});

test("a companion edit in a split, catalog refresh or disposal retires an outstanding choice", async ({ page }) => {
    const fixture = await setup(page);
    const mark = page.locator("#first .st-value-mark").last();
    for (const action of ["replace", "refresh", "dispose"]) {
        await mark.click();
        await page.getByRole("searchbox").fill("i4");
        const apply = await page.getByRole("button", { name: "Apply" }).elementHandle();
        if (action === "replace") {
            const pending = await fixture.evaluateHandle(({ second: { editor } }) => {
                editor.reveal({ revision: editor.document().revision, from: 0, to: 6 }, { select: true });
                return editor.captureInsertion()!;
            });
            await apply!.click();
            expect(await pending.evaluate((input) => input.insert("square"))).toBe(true);
        } else
            await fixture.evaluate(({ first }, action) => {
                if (action === "refresh") first.picker.refresh();
                else first.editor.dispose();
            }, action);
        await expect(page.locator(".icon-picker")).toHaveCount(0);
        await apply!.evaluate((button) => (button as HTMLButtonElement).click());
        expect(await fixture.evaluate((f) => f.text())).toBe("square:i0");
    }
});

test("a pending insertion in another pane leaves the chosen icon available for retry", async ({ page }) => {
    const f = await setup(page);
    const search = page.getByRole("searchbox");
    const apply = page.getByRole("button", { name: "Apply" });
    const capture = () => f.evaluateHandle(({ second }) => second.editor.captureInsertion()!);
    for (const early of [true, false]) {
        let pending = early ? await capture() : undefined;
        await page.locator("#first .st-value-mark").last().click();
        await search.fill("i42");
        await search.press("ArrowRight");
        pending ??= await capture();
        expect(await pending.evaluate((input) => input.isCurrent())).toBe(true);
        if (early) await apply.click();
        else await search.press("Enter");
        expect(await f.evaluate((f) => f.text())).toBe("circle:i0");
        await expect(page.locator(".icon-picker [role=status]")).toContainText("another pane");
        await expect(page.locator(".icon-grid [aria-pressed=true]")).toHaveAccessibleName("i420");
        await pending.evaluate((input) => input.cancel());
        await expect(page.locator(".icon-picker [role=status]")).toBeHidden();
        if (early) await page.keyboard.press("Enter");
        else await apply.click();
        expect(await f.evaluate((f) => f.text())).toBe("circle:i420");
        await page.keyboard.press("Control+z");
        expect(await f.evaluate((f) => f.text())).toBe("circle:i0");
    }
});

test("read-only panes allow inspection but never apply", async ({ page }) => {
    const f = await setup(page, "circle:i1", 500, true);
    await page.locator("#first .st-value-mark").last().click();
    await expect(page.locator(".icon-grid [aria-current=true]")).toHaveAccessibleName("i1");
    await expect(page.getByRole("button", { name: "Apply" })).toHaveCount(0);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Close" }).click();
    expect(await f.evaluate((f) => f.text())).toBe("circle:i1");
});

test("preview work follows the visible grid and mounted lines, including late paints", async ({ page }) => {
    const samples = [];
    for (const count of [100, 1000, 10000]) {
        const fixture = await setup(page, "circle:i0\n".repeat(10000), count);
        const stats = () => fixture.evaluate((f) => f.stats);
        const mark = page.locator("#first .st-value-mark").nth(1);
        await expect(mark).toBeVisible();
        const source = await stats();
        expect(source.live).toBeLessThan(250);
        await mark.click();
        const search = page.getByRole("searchbox");
        const grid = page.locator(".icon-grid");
        await expect(grid.locator("button").first()).toBeVisible();
        const open = await stats();
        samples.push([open.draws - source.draws, open.live - source.live]);
        expect(open.live - source.live).toBeLessThan(60);
        await search.press("ArrowRight");
        expect(await stats()).toEqual(open);
        await search.press("End");
        await expect(grid.locator("[aria-pressed=true] canvas")).toHaveAttribute("data-key", "circle:i" + (count - 1));
        await search.press("Escape");
        expect((await stats()).live).toBe(source.live);
        const before = await stats();
        await fixture.evaluate((f) => f.first.editor.reveal({ line: 0, column: 9 }, { focus: true, select: true }));
        await page.keyboard.type(" ");
        await expect.poll(() => fixture.evaluate((f) => f.text())).toBe("circle:i0 ");
        await fixture.evaluate((f) => {
            f.first.editor.viewport.flush();
            f.second.editor.viewport.flush();
        });
        expect(await stats()).toEqual(before);
        expect(
            await fixture.evaluate((f) => {
                f.first.picker.dispose();
                f.second.editor.dispose();
                return f.stats.live;
            })
        ).toBe(0);
    }
    expect(samples[0]).toEqual(samples[1]);
    expect(samples[0]).toEqual(samples[2]);
});

test("wide rows draw only nearby previews and keep hits aligned across horizontal scroll", async ({ page }) => {
    for (const count of [34, 35]) {
        const row = Array.from({ length: count }, (_, i) => ("circle:i" + (i + 10)).padEnd(15)).join("");
        const f = await setup(page, (row + "\n").repeat(800));
        const first = page.locator("#first .st-viewport-row[data-line='0']");
        for (const [index, left] of [0, 1800, 100000, 0].entries()) {
            const result = await f.evaluate(({ first, second, stats }, left) => {
                let visible = 0,
                    missing = 0;
                for (const { editor } of [first, second]) {
                    const v = editor.viewport;
                    v.scrollTo({ left });
                    v.flush();
                    const bounds = v.element.querySelector(".st-viewport-layer")!.getBoundingClientRect();
                    for (const mark of v.element.querySelectorAll(".st-value-mark")) {
                        const box = mark.getBoundingClientRect();
                        if (
                            box.right <= bounds.left ||
                            box.left >= bounds.right ||
                            box.bottom <= bounds.top ||
                            box.top >= bounds.bottom
                        )
                            continue;
                        visible++;
                        if (!mark.firstChild) missing++;
                    }
                }
                return {
                    visible,
                    missing,
                    live: stats.live,
                    draws: stats.draws,
                    previews: document.querySelectorAll(".st-value-mark > span").length
                };
            }, left);
            expect(result.visible).toBeGreaterThan(0);
            expect(result.missing).toBe(0);
            expect(result.live).toBeLessThan(result.visible * 1.7);
            if (index === 0) expect(result.draws).toBe(result.live);
            expect(result.previews).toBe(result.live);
            const symbol = await first.evaluate((node) => {
                const clip = node.closest(".st-viewport-layer")!.getBoundingClientRect();
                const values = Array.from(node.querySelectorAll<HTMLElement>(".st-value")).filter((el) => {
                    const rect = el.getBoundingClientRect();
                    return el.textContent!.startsWith("i") && rect.left > clip.left + 24 && rect.right < clip.right;
                });
                return values.at(-1)!.textContent!;
            });
            const offset = row.indexOf(symbol);
            const value = first.locator(".st-value").filter({ hasText: symbol });
            const mark = first.locator(`.st-value-mark:has(canvas[data-key="circle:${symbol}"])`).last();
            await mark.click();
            await expect(page.locator(".icon-grid [aria-current]")).toHaveAccessibleName(symbol);
            await page.keyboard.press("Escape");
            await value.click({ position: { x: 1, y: 5 } });
            expect(await f.evaluate((f) => f.first.editor.view.getSnapshot().selection.head)).toBe(offset);
        }
    }
});
