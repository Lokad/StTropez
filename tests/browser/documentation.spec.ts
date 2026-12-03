import { test, expect } from "./fixtures.ts";
import type { DocumentationView } from "../../src/browser/documentation.ts";
declare global {
    interface Window {
        documentationTest: { view: DocumentationView; opened: string[]; allowed: boolean; retired?: HTMLButtonElement };
    }
}

test("documentation preserves format, renders the focused subset and leaves HTML and unauthorized links inert", async ({
    page
}) => {
    await page.goto("/protocol/");
    await page.evaluate(() => {
        const host = document.createElement("section");
        host.id = "documentation-test";
        document.body.append(host);
        const opened: string[] = [],
            view = window.protocolFixture.mountDocumentation(host, {
                canOpenLink: (target) => window.documentationTest.allowed && target.startsWith("help:"),
                openLink: (target) => opened.push(target)
            });
        window.documentationTest = { view, opened, allowed: true };
        view.setContent([
            { kind: "plaintext", value: "**literal** <img src=x onerror=alert(1)>" },
            {
                kind: "markdown",
                value: "A **strong** and *emphasized* paragraph with `code` and an_under_score.\n\n- First **item**\n- Second\n\n3. Ordered\n4. Again\n\n~~~ts\n<script>alert(1)</script>\n~~~\n\n[Help](help:topic(one)) [Rejected](javascript:alert(1)) ![image](https://invalid.example/image.png)"
            },
            {
                kind: "markdown",
                value: "Cost → total · net\n---\n## Rate ##\n> First\n>\n> Second\n###### Notes"
            }
        ]);
    });
    const root = page.locator("#documentation-test");
    await expect(root.locator(".st-documentation-plain")).toHaveText("**literal** <img src=x onerror=alert(1)>");
    await expect(root.locator("strong")).toHaveText(["strong", "item"]);
    await expect(root.locator("em")).toHaveText("emphasized");
    await expect(root.locator("ul li")).toHaveText(["First item", "Second"]);
    await expect(root.locator("ol")).toHaveAttribute("start", "3");
    await expect(root.locator("pre code")).toHaveText("<script>alert(1)</script>");
    await expect(root.locator("pre code")).toHaveAttribute("data-language", "ts");
    await expect(root.locator("p:has(+ hr)")).toHaveText("Cost → total · net");
    await expect(root.getByRole("separator")).toBeVisible();
    await expect(root.getByRole("heading", { name: "Rate", level: 2 })).toBeVisible();
    await expect(root.getByRole("heading", { name: "Notes", level: 6 })).toBeVisible();
    await expect(root.locator("blockquote > p")).toHaveText(["First", "Second"]);
    await expect(root.locator("img,script,iframe,a[href]")).toHaveCount(0);
    await expect(root.getByRole("button")).toHaveCount(1);
    await expect(root.getByRole("button", { name: "Help", exact: true })).toHaveAttribute("title", "help:topic(one)");
    await root.getByRole("button", { name: "Help", exact: true }).click();
    expect(await page.evaluate(() => window.documentationTest.opened)).toEqual(["help:topic(one)"]);
    await page.evaluate(() => {
        window.documentationTest.allowed = false;
    });
    await root.getByRole("button", { name: "Help", exact: true }).click();
    expect(await page.evaluate(() => window.documentationTest.opened)).toEqual(["help:topic(one)"]);
    const result = await page.evaluate(() => {
        const state = window.documentationTest;
        state.retired = document.querySelector<HTMLButtonElement>("#documentation-test button")!;
        state.allowed = true;
        state.view.setContent([{ kind: "markdown", value: "Replacement" }]);
        state.retired.click();
        state.view.dispose();
        state.view.setContent([{ kind: "markdown", value: "[Later](help:later)" }]);
        state.retired.click();
        return { opened: state.opened, children: document.getElementById("documentation-test")!.childElementCount };
    });
    expect(result).toEqual({ opened: ["help:topic(one)"], children: 0 });
});

test("documentation renders large unmatched punctuation without losing text or expanding DOM", async ({ page }) => {
    await page.goto("/protocol/");
    const result = await page.evaluate(() => {
        const host = document.createElement("section");
        host.id = "documentation-test";
        document.body.append(host);
        const view = window.protocolFixture.mountDocumentation(host);
        const text = "[ ".repeat(30000) + "* ".repeat(30000),
            start = performance.now();
        view.setContent([{ kind: "markdown", value: text }]);
        const large = {
            exact: host.textContent === text,
            nodes: host.querySelectorAll("*").length,
            elapsedMs: performance.now() - start
        };
        view.dispose();
        return large;
    });
    expect(result.exact).toBe(true);
    expect(result.nodes).toBeLessThan(5);
});

test("documentation bounds link destinations before interpreting nested host content", async ({ page }) => {
    await page.goto("/protocol/");
    const result = await page.evaluate(() => {
        const host = document.createElement("section"),
            checked: string[] = [],
            opened: string[] = [];
        const view = window.protocolFixture.mountDocumentation(host, {
            canOpenLink: (target) => {
                checked.push(target);
                return true;
            },
            openLink: (target) => opened.push(target)
        });
        const boundary = "x".repeat(8192),
            oversized = `[long](${boundary}x)`,
            padded = `[padded](${" ".repeat(8192)}help:topic)`;
        const nested = "[a](".repeat(16000) + "b c" + ")".repeat(16000);
        view.setContent([
            {
                kind: "markdown",
                value: `[boundary](${boundary})\n\n${oversized}\n\n${padded}\n\n${nested}\n\n[after](help:after)`
            }
        ]);
        const paragraphs = [...host.querySelectorAll("p")].map((node) => node.textContent),
            buttons = [...host.querySelectorAll("button")];
        buttons.forEach((button) => button.click());
        const result = {
            labels: buttons.map((button) => button.textContent),
            exact: paragraphs.slice(1, 4).every((text, i) => text === [oversized, padded, nested][i]),
            checked: checked.map((target) => target.length),
            opened: opened.map((target) => target.length)
        };
        view.dispose();
        return result;
    });
    expect(result).toEqual({
        labels: ["boundary", "after"],
        exact: true,
        checked: [8192, 10, 8192, 10],
        opened: [8192, 10]
    });
});
