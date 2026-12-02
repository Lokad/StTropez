import { snapshot, button, waitForReview } from "../helpers/host-page.ts";
import { test, expect } from "./fixtures.ts";
import type { Page } from "@playwright/test";
const input = (page: Page) => page.getByRole("textbox", { name: "Comparison working source", exact: true });
async function exact(page: Page, text: string): Promise<void> {
    expect(
        await page.evaluate((text) => {
            const f = window.hostFixture;
            return f.snapshot().source.length === text.length && f.range(0, text.length) === text;
        }, text)
    ).toBe(true);
}
const appendFirst = (text: string, insert: string) => {
    const at = text.indexOf("\r\n");
    return text.slice(0, at) + insert + text.slice(at);
};
async function typeFirst(page: Page, text: string): Promise<void> {
    await input(page).press("Control+Home");
    await input(page).press("End");
    await input(page).pressSequentially(text);
    await waitForReview(page, 2);
}
async function setup(page: Page, host: string, original: string): Promise<void> {
    await page.goto(`/hosts/${host}/`);
    await expect(page.getByRole("textbox", { name: "Primary source", exact: true })).toBeVisible();
    await page.evaluate((text) => {
        const f = window.hostFixture,
            s = f.snapshot();
        f.editSource(s.source.revision, [{ from: 0, to: s.source.length, insert: text }]);
        f.selectSource("primary", f.snapshot().source.revision, { anchor: text.length - 2, head: text.length - 8 });
        f.selectSource("secondary", f.snapshot().source.revision, { anchor: text.length - 11, head: text.length - 14 });
    }, original);
    await button(page, "Open source review").click();
    await waitForReview(page, 2);
    await button(page, "Save source").click();
    await expect.poll(async () => (await snapshot(page)).pendingSaves.length).toBe(1);
    await page.evaluate(() => window.hostFixture.finishSave());
    await expect.poll(async () => (await snapshot(page)).source.serverVersion).toBe("v1");
    await button(page, "Use saved baseline").click();
    await waitForReview(page, 2);
}
async function dispose(page: Page): Promise<void> {
    await page.evaluate(() => window.hostFixture.dispose());
}
async function wordPoint(page: Page, label: string, offset: number): Promise<{ x: number; y: number }> {
    const root = page.locator(`.st-editor:has(> textarea[aria-label="${label}"])`);
    await root.scrollIntoViewIfNeeded();
    return root.evaluate((element, offset) => {
        const row = [...element.querySelectorAll<HTMLElement>(".st-viewport-row")].find(
            (r) => Number(r.dataset.from) <= offset && Number(r.dataset.to) > offset
        );
        if (!row) throw new Error("Missing captured source row.");
        const nodes: Text[] = [],
            walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) nodes.push(node as Text);
        const at = (index: number) => {
            for (const node of nodes) {
                if (index <= node.length) return { node, index };
                index -= node.length;
            }
            throw new Error("Missing source character.");
        };
        const a = at(offset - Number(row.dataset.from)),
            b = at(offset - Number(row.dataset.from) + 1),
            range = document.createRange();
        range.setStart(a.node, a.index);
        range.setEnd(b.node, b.index);
        const r = range.getBoundingClientRect();
        element.setAttribute("data-trusted-word", "false");
        element.addEventListener(
            "dblclick",
            (event) => element.setAttribute("data-trusted-word", String(event.isTrusted)),
            { once: true }
        );
        return { x: r.left + r.width * 0.25, y: r.top + r.height * 0.5 };
    }, offset);
}
test(`comparison typing survives remote review, reviewed-save failure and retry without remounting`, async ({
    page
}) => {
    const original = Array(60).fill("const sample = '😀 é';").join("\r\n");
    await setup(page, "plain", original);
    const target = input(page);
    await target.press("Control+Home");
    await waitForReview(page, 2);
    const root = page.locator('.st-editor:has(> textarea[aria-label="Comparison working source"])');
    await root.scrollIntoViewIfNeeded();
    const point = await wordPoint(page, "Comparison working source", 8);
    const before = await snapshot(page),
        ids = before.bindings.views.map((v) => v.viewId),
        viewId = before.bindings.comparison!.viewId;
    await target.evaluate((node) => node.setAttribute("data-retained-review", "yes"));
    await page.mouse.dblclick(point.x, point.y);
    await waitForReview(page, 2);
    expect(await root.getAttribute("data-trusted-word")).toBe("true");
    const selected = await snapshot(page);
    expect(selected.bindings.comparison!.selection).toMatchObject({ anchor: 6, head: 12 });
    expect(selected.history).toEqual(before.history);
    expect(selected.bindings.views.map((v) => v.selection)).toEqual(before.bindings.views.map((v) => v.selection));
    await target.pressSequentially("q");
    await waitForReview(page, 2);
    let working = original.slice(0, 6) + "q" + original.slice(12);
    await exact(page, working);
    const edited = await snapshot(page);
    expect(edited.history.undoDepth).toBe(before.history.undoDepth + 1);
    expect(edited.bindings.comparison!.baseline!.version).toBe("reference:saved-v1");
    for (let i = 0; i < edited.bindings.views.length; i++) {
        expect(edited.bindings.views[i]!.selection.anchor).toBe(before.bindings.views[i]!.selection.anchor - 5);
        expect(edited.bindings.views[i]!.selection.head).toBe(before.bindings.views[i]!.selection.head - 5);
    }
    await target.press("Control+z");
    await waitForReview(page, 2);
    await exact(page, original);
    expect((await snapshot(page)).source.dirty).toBe(false);
    await target.press("Control+Shift+z");
    await waitForReview(page, 2);
    await exact(page, working);
    await button(page, "Next change").click();
    await button(page, "Use baseline").click();
    await waitForReview(page, 2);
    await exact(page, original);
    await target.press("Control+z");
    await waitForReview(page, 2);
    await exact(page, working);
    await target.press("Control+s");
    await expect(target).toBeFocused();
    await expect.poll(async () => (await snapshot(page)).pendingSaves.length).toBe(1);
    await typeFirst(page, " later");
    working = appendFirst(working, " later");
    await page.evaluate(() => {
        window.hostFixture.externalWrite("remote source\r\n");
        window.hostFixture.finishSave();
    });
    await expect.poll(async () => (await snapshot(page)).saveConflict?.observedVersion).toBe("v2");
    await button(page, "Review remote source").click();
    await typeFirst(page, " reading");
    working = appendFirst(working, " reading");
    await page.evaluate(() => window.hostFixture.finishConflictReview());
    await waitForReview(page, 2);
    await exact(page, working);
    expect(await target.getAttribute("data-retained-review")).toBe("yes");
    await expect(target).toBeFocused();
    expect((await snapshot(page)).bindings.comparison!.viewId).toBe(viewId);
    expect((await snapshot(page)).bindings.comparison!.baseline!.version).toBe("reference:conflict-v2");
    expect(await page.evaluate(() => window.hostFixture.referenceRange(0, 15))).toBe("remote source\r\n");
    await button(page, "Save reviewed source").click();
    await expect.poll(async () => (await snapshot(page)).pendingSaves[0]?.expectedServerVersion).toBe("v2");
    await typeFirst(page, " correction");
    working = appendFirst(working, " correction");
    const beforeFailure = await snapshot(page);
    await page.evaluate(() => window.hostFixture.failSave());
    await expect.poll(async () => (await snapshot(page)).source.saveStatus).toBe("failed");
    await expect.poll(async () => (await snapshot(page)).pendingCommands).toBe(0);
    await waitForReview(page, 2);
    const failed = await snapshot(page);
    await exact(page, working);
    expect(failed.history).toEqual(beforeFailure.history);
    expect(failed.bindings.comparison!.selection).toEqual(beforeFailure.bindings.comparison!.selection);
    expect(failed.bindings.views.map((v) => v.selection)).toEqual(beforeFailure.bindings.views.map((v) => v.selection));
    await expect(target).toBeFocused();
    const saved = working;
    await button(page, "Save reviewed source").click();
    await expect.poll(async () => (await snapshot(page)).pendingSaves[0]?.expectedServerVersion).toBe("v2");
    await typeFirst(page, " tail");
    working = appendFirst(working, " tail");
    await page.evaluate(() => window.hostFixture.finishSave());
    await expect.poll(async () => (await snapshot(page)).source.serverVersion).toBe("v3");
    await expect.poll(async () => (await snapshot(page)).pendingCommands).toBe(0);
    await waitForReview(page, 2);
    await exact(page, working);
    expect((await snapshot(page)).source.dirty).toBe(true);
    await target.press("Control+z");
    await waitForReview(page, 2);
    await exact(page, saved);
    expect((await snapshot(page)).source.dirty).toBe(false);
    await target.press("Control+Shift+z");
    await waitForReview(page, 2);
    await exact(page, working);
    const after = await snapshot(page);
    expect(after.bindings.views.map((v) => v.viewId)).toEqual(ids);
    expect(after.bindings.comparison!.viewId).toBe(viewId);
    expect(after.bindings.mounts).toBe(before.bindings.mounts);
    expect(after.activity.background).toBeGreaterThan(before.activity.background);
    await expect(target).toBeFocused();
    await dispose(page);
});
async function conflict(page: Page, host: string): Promise<string> {
    const original = "const sample = 123;\r\nrow two";
    await setup(page, host, original);
    await typeFirst(page, " local");
    await button(page, "Save source").click();
    await expect.poll(async () => (await snapshot(page)).pendingSaves.length).toBe(1);
    await page.evaluate(() => {
        window.hostFixture.externalWrite("remote source\r\n");
        window.hostFixture.finishSave();
    });
    await expect.poll(async () => (await snapshot(page)).saveConflict?.observedVersion).toBe("v2");
    return appendFirst(original, " local");
}
test(`a reference update preserves the comparison input without taking focus from the host form`, async ({ page }) => {
    const working = await conflict(page, "plain"),
        target = input(page);
    await target.evaluate((node) => node.setAttribute("data-retained-review", "yes"));
    await button(page, "Review remote source").click();
    const field = page.getByRole("textbox", { name: "Configuration path", exact: true });
    await field.fill("while-reading.csv");
    await page.evaluate(() => window.hostFixture.finishConflictReview());
    await waitForReview(page, 2);
    await exact(page, working);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("while-reading.csv");
    await expect(target).toHaveAttribute("data-retained-review", "yes");
    expect((await snapshot(page)).bindings.comparison!.baseline!.version).toBe("reference:conflict-v2");
    await dispose(page);
});
test(`a reference reply during actual comparison typing retains every character and one shared undo group`, async ({
    page
}) => {
    const working = await conflict(page, "plain"),
        target = input(page);
    await button(page, "Review remote source").click();
    await target.press("Control+Home");
    await target.press("End");
    await target.evaluate((node) => {
        node.setAttribute("data-retained-review", "yes");
        node.addEventListener(
            "input",
            (event) =>
                node.setAttribute(
                    "data-reply-during-input",
                    String(event.isTrusted && window.hostFixture.finishConflictReview())
                ),
            { once: true }
        );
    });
    const before = await snapshot(page);
    await target.pressSequentially(" streamed");
    await waitForReview(page, 2);
    await exact(page, appendFirst(working, " streamed"));
    await expect(target).toBeFocused();
    await expect(target).toHaveAttribute("data-retained-review", "yes");
    await expect(target).toHaveAttribute("data-reply-during-input", "true");
    const after = await snapshot(page);
    expect(after.bindings.comparison!.baseline!.version).toBe("reference:conflict-v2");
    expect(after.history.undoDepth).toBe(before.history.undoDepth + 1);
    await target.press("Control+z");
    await waitForReview(page, 2);
    await exact(page, working);
    await target.press("Control+Shift+z");
    await waitForReview(page, 2);
    await exact(page, appendFirst(working, " streamed"));
    await dispose(page);
});
test("typing after a double-click in the middle of a long word replaces that word", async ({ page }) => {
    const original = "x".repeat(200000),
        middle = original.length / 2;
    await setup(page, "plain", original);
    const target = page.getByRole("textbox", { name: "Primary source", exact: true });
    await target.focus();
    await page.evaluate((offset) => {
        const f = window.hostFixture;
        f.selectSource("primary", f.snapshot().source.revision, { anchor: offset, head: offset });
    }, middle);
    await target.press("ArrowRight");
    await target.press("ArrowLeft");
    await waitForReview(page, 2);
    const point = await wordPoint(page, "Primary source", middle);
    await page.mouse.dblclick(point.x, point.y);
    await page.keyboard.type("q");
    await waitForReview(page, 2);
    await exact(page, "q");
    expect(await page.evaluate((length) => window.hostFixture.referenceRange(0, length), original.length)).toBe(
        original
    );
});
