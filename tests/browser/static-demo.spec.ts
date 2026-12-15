import { expect, test } from "./fixtures.ts";
import { latch } from "../helpers/latch.ts";
import { runDemoWalkthrough } from "./demo-walkthrough.ts";
import { readFile } from "node:fs/promises";

test("keyboard check exports the observed result, differences and unfinished steps locally", async ({
    page,
    baseURL
}) => {
    await page.goto(new URL("keyboard.html", baseURL).href);
    const requests: string[] = [];
    page.on("request", (request) => {
        if (/^https?:/.test(request.url())) requests.push(request.url());
    });
    await page.getByLabel("Windows layout").selectOption({ label: "US QWERTY" });
    await page.getByLabel("Input source").selectOption({ label: "Browser automation" });
    await page.getByRole("button", { name: "Start check" }).click();
    const editor = page.getByRole("textbox", { name: "Sample editor" });
    const next = page.getByRole("button", { name: "Record pass and continue" });
    await expect(next).toBeDisabled();
    await editor.press("Control+/");
    await expect(next).toBeEnabled();
    await next.click();
    await editor.press("x");
    await expect(next).toBeDisabled();
    await page.getByRole("button", { name: "Something else happened" }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download JSON" }).click();
    const file = await download;
    const trace = JSON.parse(await readFile((await file.path())!, "utf8"));
    expect(file.suggestedFilename()).toBe("keyboard-us-qwerty.json");
    expect(trace).toMatchObject({
        layout: "US QWERTY",
        inputSource: "Browser automation",
        steps: [
            { id: "line-comment", result: "passed", before: { text: "return 2;" }, after: { text: "// return 2;" } },
            { id: "quick-fix", result: "different", after: { text: "xreturn 2;", head: 1 } },
            { id: "indent", result: "in-progress", events: [] }
        ]
    });
    expect(trace.steps[0].events).toContainEqual(
        expect.objectContaining({
            target: "editor",
            type: "keydown",
            code: "Slash",
            ctrlKey: true,
            altGraph: false
        })
    );
    expect(trace.steps[1].events).toContainEqual(
        expect.objectContaining({
            target: "editor",
            type: "beforeinput",
            inputType: "insertText",
            data: "x"
        })
    );
    expect(requests).toEqual([]);
});

test("browser-only demo completes the real editing and review walkthrough below a repository path", async ({
    page,
    baseURL
}) => {
    const requests: string[] = [],
        sockets: string[] = [];
    page.on("request", (request) => requests.push(request.url()));
    page.on("websocket", (socket) => sockets.push(socket.url()));
    const root = new URL(baseURL!);
    await runDemoWalkthrough(page, root.href);
    expect(sockets).toEqual([]);
    expect(
        requests.every((request) => {
            const url = new URL(request);
            return url.origin === root.origin && url.pathname.startsWith(root.pathname);
        })
    ).toBe(true);
});

test("map markers share lazy artwork across both sides of Changes", async ({ page, baseURL }) => {
    const load = latch<void>();
    let requests = 0;
    await page.route("**/marker-art-*.js", async (route) => {
        requests++;
        await load.promise;
        await route.continue();
    });
    await page.goto(baseURL!);
    await expect(page.getByRole("textbox", { name: "main.ts", exact: true })).toBeVisible();
    expect(requests).toBe(0);
    const value = page.locator("#editor .st-icon-value").first();
    const left = () => value.evaluate((node) => node.getBoundingClientRect().left);
    let reserved: number;
    try {
        await page.locator("#sample").selectOption("icons");
        await expect(value).toHaveText("circle");
        await page.evaluate(async () => {
            await document.fonts.ready;
        });
        reserved = await left();
    } finally {
        load.resolve();
    }
    const painted = (selector: string) =>
        page
            .locator(selector)
            .evaluateAll(
                (nodes) =>
                    nodes.filter(
                        (node) => (node as HTMLCanvasElement).getContext("2d")!.getImageData(32, 32, 1, 1).data[3]
                    ).length
            );
    await expect.poll(() => painted("#editor .st-icon-mark canvas")).toBe(12);
    expect(await left()).toBe(reserved);
    await page.locator("#editor .st-icon-mark").first().click();
    await expect.poll(() => painted(".st-icon-grid canvas")).toBe(5);
    await expect(page.getByRole("button", { name: "Diamond" })).toHaveCount(0);
    await page.getByRole("button", { name: "Square" }).click();
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(value).toHaveText("square");
    await page.locator('[data-panel="changes"]').click();
    await expect.poll(() => painted("#panel-content .st-icon-mark canvas")).toBe(24);
    expect(requests).toBe(1);
});

test("browser worker failure leaves typing/save usable and Retry synchronizes the latest code", async ({
    page,
    baseURL
}) => {
    let block = true;
    const retry = latch<void>();
    await page.route("**/demo-language-worker.js", async (route) => {
        if (block) await route.abort();
        else {
            await retry.promise;
            await route.continue();
        }
    });
    await page.goto(baseURL!);
    await expect(page.locator("#language-status")).toHaveText("Language service unavailable");
    const source = page.getByRole("textbox", { name: "main.ts", exact: true });
    await source.press("Control+End");
    await source.pressSequentially("\n// Saved while provider unavailable");
    await source.press("Control+s");
    await expect(page.locator("#status")).toContainText("Saved in this browser");
    block = false;
    await page.getByRole("button", { name: "Retry language service", exact: true }).click();
    try {
        await source.press("Control+End");
        await source.pressSequentially("\nMath.ma");
        await source.press("Control+Space");
        await expect(page.getByLabel("Language command", { exact: true })).toContainText("completions");
    } finally {
        retry.resolve();
    }
    await expect(page.locator("#language-status")).toHaveText("Language ready", { timeout: 30000 });
    await expect(page.locator("#editor")).toContainText("// Saved while provider unavailable");
    await expect(page.getByRole("option", { name: "max", exact: true })).toBeVisible();
    await page.getByRole("option", { name: "max", exact: true }).click();
    await expect(page.locator("#editor")).toContainText("Math.max");
});
