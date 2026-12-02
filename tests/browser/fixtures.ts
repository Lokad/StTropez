import { test as base, expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { captureBrowserErrors } from "../helpers/browser-errors.ts";

export { expect };

export function warnsBeforeUnload(page: Page): Promise<boolean> {
    return page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
}

export async function expectPanelKeyReserved(control: Locator, key: "Escape" | "Enter" | "ArrowRight") {
    const consumed = await control.evaluate(
        (node, key) =>
            [{ keyCode: 229 }, { modifierAltGraph: true }, { isComposing: true }, { shiftKey: true }].map((detail) => {
                const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...detail });
                node.dispatchEvent(event);
                return event.defaultPrevented;
            }),
        key
    );
    expect(consumed).toEqual([false, false, false, false]);
    await expect(control).toBeFocused();
}

/** Scheduled editor work only. Specs separately await services, mount counts and native controls. */
export async function ready(page: Page, timeout = 30_000): Promise<void> {
    await page.waitForFunction(
        () =>
            (window.hostFixture ?? window.editingFixture ?? window.viewportFixture ?? window.comparisonFixture)
                ?.settled === true,
        undefined,
        { timeout }
    );
}

export const test = base.extend<{ browserErrors: ReturnType<typeof captureBrowserErrors> }>({
    browserErrors: [
        async ({ context }, use) => {
            const errors = captureBrowserErrors(context);
            try {
                await use(errors);
            } finally {
                errors.dispose();
                errors.assertClean();
            }
        },
        { auto: true }
    ]
});

// Firefox can stall deleting these protocol contexts. Closing its private process also closes its context.
export const isolatedTest = test.extend({
    context: async ({ browser, browserName, baseURL }, use) => {
        const privateBrowser =
            browserName === "firefox" ? await browser.browserType().launch({ headless: true }) : undefined;
        const context = await (privateBrowser ?? browser).newContext({
            ...(baseURL ? { baseURL } : {}),
            viewport: { width: 1440, height: 900 }
        });
        try {
            await use(context);
        } finally {
            if (privateBrowser) await privateBrowser.close();
            else await context.close();
        }
    }
});
