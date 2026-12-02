import { ready, test, expect } from "./fixtures.ts";
import type { Page } from "@playwright/test";
import { hostTextEquals } from "../helpers/host-scene.mjs";
const snapshot = (page: Page) => page.evaluate(() => window.hostFixture.snapshot());
const input = (page: Page, name = "Primary source") => page.getByRole("textbox", { name, exact: true });
const click = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();
const version = (page: Page, id: string) => page.getByRole("combobox", { name: "Review version", exact: true }).selectOption(id);

async function exact(page: Page, value: string, reference = false): Promise<void> { expect(await hostTextEquals(page, value, reference ? "reference" : "source")).toBe(true); }
async function mount(page: Page, host: string, text: string): Promise<void> {
     await page.goto(`/hosts/${host}/`);
    await page.evaluate(text => { const f = window.hostFixture; f.editSource(f.snapshot().source.revision, [{ from: 0, to: f.snapshot().source.length, insert: text }]); }, text);
    await click(page, "Open source review"); await ready(page); await click(page, "Use working baseline"); await ready(page);
}
async function append(page: Page, text: string): Promise<void> { await input(page).press("Control+End"); await ready(page); await page.keyboard.insertText(text); await ready(page); }

test(`plain selected versions, hunk restore and saved history stay independent of working Save and Run`, async ({ page }) => {
    test.setTimeout(120000);
    const original = "base alpha\r\nstable beta\r\nlast 😀";
    await mount(page, "plain", original); const initial = await snapshot(page), sourceId = initial.source.id;
    const selector = page.getByRole("combobox", { name: "Review version", exact: true });
    await selector.locator('option[value="server"]').evaluate(node => { node.setAttribute("data-retained", "server-choice"); });
    await click(page, "Prompt close");
    expect((await snapshot(page)).bindings.mounts).toBe(initial.bindings.mounts);
    await click(page, "Cancel close");
    await click(page, "Keep draft version"); await append(page, " human"); await version(page, "draft"); expect((await snapshot(page)).variants.status).toBe("loading");
    await append(page, " later"); await click(page, "Finish version load"); await ready(page); const changed = original + " human later";
    await exact(page, changed); await exact(page, original, true); expect((await snapshot(page)).source.serverVersion).toBe("v0");
    await click(page, "Next change");
    await click(page, "Use baseline");
    await ready(page);
    await exact(page, original);
    await input(page).press("Control+s"); await expect.poll(async () => (await snapshot(page)).pendingSaves.length).toBe(1);
    await append(page, " after save"); await click(page, "Finish save"); await expect.poll(async () => (await snapshot(page)).source.serverVersion).toBe("v1"); await ready(page);
    expect((await snapshot(page)).source.dirty).toBe(true); await input(page, "Secondary source").press("Control+z"); await ready(page); await exact(page, original); expect((await snapshot(page)).source.dirty).toBe(false);
    await version(page, "saved"); await click(page, "Finish version load"); await ready(page); await exact(page, original, true);
    expect((await snapshot(page)).variants.selected!.version).toBe("reference:saved-v1");
    await page.evaluate(() => window.hostFixture.externalWrite("remote\r\ncaptured")); await version(page, "server");
    await page.evaluate(() => window.hostFixture.externalWrite("newer remote")); await append(page, " live"); await click(page, "Finish version load"); await ready(page);
    await exact(page, "remote\r\ncaptured", true); await exact(page, original + " live"); expect((await snapshot(page)).source.serverVersion).toBe("v1");
    await expect(page.getByRole("combobox", { name: "Review version", exact: true })).toHaveValue("__captured");
    await expect(selector.locator('option[value="server"]')).toHaveAttribute("data-retained", "server-choice");
    await expect(page.getByLabel("Version review status", { exact: true })).toContainText(`Reference: ${(await snapshot(page)).comparisonReference.version}.`);
    const historical = (await snapshot(page)).variants.choices.find(choice => choice.kind === "history")!;
    await version(page, historical.id); await click(page, "Finish version load"); await ready(page); await exact(page, "start", true); await exact(page, original + " live");
    await click(page, "Run captured inputs"); await expect.poll(async () => (await snapshot(page)).pendingRuns.length).toBe(1);
    const running = await snapshot(page); expect(running.pendingRuns[0]).toMatchObject({ sourceId, sourceRevision: running.source.revision, sourceLength: original.length + 5 });
    expect(await page.evaluate(() => window.hostFixture.runCapture(0)!.source.slice(-5))).toBe(" live"); await click(page, "Finish run");
    await expect.poll(async () => (await snapshot(page)).activity.pendingRuns).toBe(0);
    const retained = await snapshot(page); await page.evaluate(() => { window.hostFixture.unmount(); window.hostFixture.mount(); }); await ready(page);
    const remounted = await snapshot(page); expect(remounted.source.id).toBe(sourceId); expect(remounted.history).toEqual(retained.history);
    expect(remounted.bindings.views.map(v => v.selectionSet)).toEqual(retained.bindings.views.map(v => v.selectionSet)); await exact(page, "start", true); await exact(page, original + " live");
    await page.evaluate(() => window.hostFixture.dispose());
});

test(`plain stale version loads and proposals preserve later typing`, async ({ page }) => {
    test.setTimeout(90000); const original = "human source\r\nkept"; await mount(page, "plain", original); await click(page, "Keep draft version");
    await page.evaluate(() => window.hostFixture.externalWrite("remote")); await version(page, "server");
    await click(page, "Replace primary panel"); await click(page, "Reopen primary source"); await ready(page); const baseline = (await snapshot(page)).bindings.comparison!.baseline;
    await click(page, "Finish version load"); await ready(page); expect((await snapshot(page)).variants.status).toBe("expired"); expect((await snapshot(page)).bindings.comparison!.baseline).toEqual(baseline); await exact(page, original);
    await version(page, "draft"); await version(page, "server"); await click(page, "Finish version load"); expect((await snapshot(page)).variants.status).toBe("loading");
    await click(page, "Finish version load"); await ready(page); await exact(page, "remote", true);
    await append(page, " later"); const later = original + " later";
    await version(page, "server"); await click(page, "Preview proposal");
    await append(page, " human"); const corrected = later + " human";
    await click(page, "Apply proposal"); await click(page, "Finish version load"); await ready(page); await exact(page, corrected);
    await click(page, "Preview proposal"); await click(page, "Apply proposal"); await ready(page);
    await exact(page, "agent proposal"); await input(page, "Secondary source").press("Control+z"); await ready(page); await exact(page, corrected);
    await page.evaluate(() => window.hostFixture.dispose());
});
