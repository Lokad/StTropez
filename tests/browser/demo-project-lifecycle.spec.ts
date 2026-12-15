import { fixtureModules } from "../helpers/fixture-modules.ts";
import { demoSample, sampleChoices } from "../../examples/demo/samples.ts";
import { test, expect } from "./fixtures.ts";

const serveModules = fixtureModules({ app: "tests/fixtures/demo/fail-project-open.ts" });

test("the focused sample picker can move past a pending project and return to the same load", async ({ page }) => {
    type Probe = { reads: number; release?: () => void };
    await page.addInitScript(() => {
        const get = IDBObjectStore.prototype.get;
        const probe: Probe = { reads: 0 };
        Object.assign(window, { shippingLoad: probe });
        IDBObjectStore.prototype.get = function (key) {
            const request = get.call(this, key);
            if (this.transaction.db.name === "sttropez-demo-projects-v1" && key === "shipping") {
                probe.reads++;
                this.transaction.addEventListener(
                    "complete",
                    (event) => {
                        event.stopImmediatePropagation();
                        const tx = this.transaction;
                        probe.release = () => tx.dispatchEvent(new Event("complete"));
                    },
                    { capture: true, once: true }
                );
            }
            return request;
        };
    });
    await page.goto("/");
    const picker = page.locator("#sample");
    await expect(picker).toBeEnabled();
    await picker.focus();
    const step = async (key: string, id: string) => {
        await page.keyboard.press(key);
        await expect(picker).toHaveValue(id);
        await expect(picker).toBeFocused();
    };
    const next = sampleChoices[sampleChoices.findIndex(({ id }) => id === "shipping") + 1]!.id;
    await step("ArrowDown", "shipping");
    await expect
        .poll(() =>
            page.evaluate(() => (window as unknown as { shippingLoad: Probe }).shippingLoad.release !== undefined)
        )
        .toBe(true);
    await step("ArrowDown", next);
    const description = page.locator("#description");
    const expected = demoSample(next).description;
    await expect(description).toHaveText(expected);
    await step("ArrowUp", "shipping");
    await step("ArrowDown", next);
    await page.evaluate(async () => {
        (window as unknown as { shippingLoad: Probe }).shippingLoad.release!();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await expect(picker).toHaveValue(next);
    await expect(description).toHaveText(expected);
    await step("ArrowUp", "shipping");
    await expect(page.getByRole("textbox", { name: "shipping.ts", exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { shippingLoad: Probe }).shippingLoad.reads)).toBe(1);
    await expect(picker).toBeFocused();
});

test("failed project opening leaves startup and the current sample retryable", async ({ page }) => {
    // Patch only the project factory boundary; model tests own construction/rollback faults.
    await serveModules(page, "/");
    await page.goto("/");
    const sample = page.locator("#sample"),
        source = page.getByRole("textbox", { name: "main.ts", exact: true });
    await expect(page.locator("#status")).toContainText("Could not open this sample");
    await expect(sample).toBeEnabled();
    await expect(source).toHaveCount(0);
    const compare = page.getByRole("button", { name: "Compare", exact: true });
    const panels = page.locator("[data-panel]"),
        save = page.getByRole("button", { name: "Save locally" });
    await expect(compare).toBeDisabled();
    await expect(save).toBeDisabled();
    await expect(page.locator("[data-panel]:disabled")).toHaveCount(await panels.count());
    await sample.selectOption("errors");
    await expect(compare).toBeEnabled();
    await expect(save).toBeEnabled();
    await expect(page.locator("[data-panel]:disabled")).toHaveCount(0);
    await expect(source).toBeVisible();
    await expect(page.locator("#language-status")).toHaveText("Language ready", { timeout: 30_000 });
    await sample.selectOption("pricing");
    await expect(source).toBeVisible();
    await expect(page.locator("#language-status")).toHaveText("Language ready", { timeout: 30_000 });
    await source.press("Control+Home");
    await source.pressSequentially("/* retained edit */");
    await page.evaluate(() => {
        (window as unknown as { demoProjectFailure: { armed: boolean } }).demoProjectFailure.armed = true;
    });
    await sample.selectOption("unicode");
    await expect(page.locator("#status")).toContainText("Could not open this sample");
    await expect(sample).toBeEnabled();
    await expect(sample).toHaveValue("pricing");
    await expect(source).toBeVisible();
    await expect(page.locator("#editor")).toContainText("/* retained edit */");
    await source.press("Control+z");
    await expect(page.locator("#editor")).not.toContainText("/* retained edit */");
    await source.press("Control+y");
    await source.press("Control+s");
    await expect(page.locator("#status")).toContainText("Saved in this browser");
    expect(
        await page.evaluate(
            () => (window as unknown as { demoProjectFailure: { reported: number } }).demoProjectFailure.reported
        )
    ).toBe(2);
    await sample.selectOption("unicode");
    await expect(page.getByRole("textbox", { name: "greetings.ts", exact: true })).toBeVisible();
    await expect(page.locator("#language-status")).toHaveText("Language ready", { timeout: 30_000 });
    await sample.selectOption("pricing");
    await expect(page.locator("#editor")).toContainText("/* retained edit */");
});
