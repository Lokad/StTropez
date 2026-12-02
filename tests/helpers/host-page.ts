import { expect, type Page } from "@playwright/test";

export const snapshot = (page: Page) => page.evaluate(() => window.hostFixture.snapshot());
export const input = (page: Page, name = "Primary source") => page.getByRole("textbox", { name, exact: true });
export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
export const sourceText = (page: Page) =>
    page.evaluate(() => {
        const host = window.hostFixture;
        return host.range(0, host.snapshot().source.length);
    });

export async function replaceSource(page: Page, text: string) {
    await page.evaluate((text) => {
        const host = window.hostFixture,
            source = host.snapshot().source;
        const result = host.editSource(source.revision, [{ from: 0, to: source.length, insert: text }]);
        if (result.status !== "done") throw new Error("Could not seed the source document.");
    }, text);
}

export async function waitForReview(page: Page, views?: number) {
    await page.waitForFunction((count) => {
        const host = window.hostFixture;
        if (!host?.settled) return false;
        const { bindings } = host.snapshot();
        return bindings.comparison !== null && (count === undefined || bindings.activeViews === count);
    }, views);
}

export async function mountReview(page: Page, text: string) {
    await page.goto("/hosts/plain/");
    await replaceSource(page, text);
    for (const name of ["Open source review", "Use working baseline"]) {
        await button(page, name).click();
        await waitForReview(page);
    }
}

export async function seedCompletion(page: Page, text: string, offset = text.indexOf("saMORE") + 2) {
    await replaceSource(page, text);
    await input(page).focus();
    await page.evaluate((offset) => {
        const host = window.hostFixture;
        if (!host.selectSource("primary", host.snapshot().source.revision, { anchor: offset, head: offset })) {
            throw new Error("Could not place the completion caret.");
        }
    }, offset);
    await page.waitForFunction(() => window.hostFixture.settled);
}

export async function offerCompletion(page: Page) {
    await input(page).press("Control+Space");
    await expect(page.getByRole("option", { name: "sample", exact: true })).toBeVisible();
}
