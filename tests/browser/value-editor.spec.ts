import type { Page } from "@playwright/test";
import type { ValueEditorSession } from "sttropez/browser";
import { expect, expectPanelKeyReserved, test } from "./fixtures.ts";

async function setup(page: Page, readOnly = false) {
    await page.goto("/controls/");
    return page.evaluateHandle(async (readOnly) => {
        const path = "/controls/app.js";
        const { mountCatalog, mountDateField, attachValueEditor } = (await import(
            path
        )) as typeof import("../fixtures/controls/main.ts");
        document.querySelector("main")!.hidden = true;
        const fixture = mountCatalog('due = "2026-12-15"; circle:i0', 10, readOnly);
        const { editor } = fixture.first;
        const dates = mountDateField(editor);
        const pending: ValueEditorSession[] = [];
        const exits: number[] = [];
        let release: () => void;
        const loading = new Promise<void>((resolve) => {
            release = resolve;
        });
        const previews: AbortSignal[] = [];
        const delayed = attachValueEditor(editor, {
            id: "delayed",
            label: "Load field",
            targets: () => [{ from: 7, to: 17, previewKey: "field" }],
            async preview(_key, root, signal) {
                const index = previews.push(signal) - 1;
                if (index === 0) await loading;
                const label = document.createElement("span");
                label.textContent = "Preview " + index;
                root.append(label);
            },
            async mount(sessionTarget, session) {
                const index = pending.push(session) - 1;
                session.signal.addEventListener("abort", () => exits.push(index));
                await loading;
                // Simulate a loader that completes even after its original pane is gone.
                const input = document.createElement("input");
                input.value = String(session.offset - sessionTarget.from);
                session.root.append(input);
                session.focus(input);
            }
        });
        editor.reveal({ line: 0, column: 7 }, { focus: true, select: true });
        return { ...fixture, dates, delayed, pending, exits, previews, release: () => release() };
    }, readOnly);
}

test("a host date field and the marker picker share a pane and preserve the surrounding source", async ({ page }) => {
    const f = await setup(page);
    const date = page.getByLabel("Due date");
    await page.keyboard.press("Alt+Shift+d");
    await expect(date).toBeFocused();
    await expectPanelKeyReserved(date, "Escape");
    await date.fill("2027-01-02");
    const leakedKeys = await f.evaluateHandle(({ first }) => {
        const keys: string[] = [];
        first.editor.element.addEventListener("keydown", (event) => keys.push(event.key), {
            signal: first.editor.signal
        });
        return keys;
    });
    await date.press("Escape");
    expect(await leakedKeys.jsonValue()).toEqual([]);
    await expect(page.getByRole("textbox", { name: "first" })).toBeFocused();
    expect(await f.evaluate((f) => f.text())).toBe('due = "2026-12-15"; circle:i0');
    await f.evaluate(({ first }) => {
        first.editor.reveal({ line: 0, column: 17 }, { focus: true, select: true });
        first.editor.commands.run("due.edit");
    });
    await date.fill("2027-01-02");
    await page.getByRole("button", { name: "Apply date" }).click();
    expect(await f.evaluate((f) => f.text())).toBe('due = "2027-01-02"; circle:i0');
    await page.keyboard.press("Control+z");
    expect(await f.evaluate((f) => f.text())).toBe('due = "2026-12-15"; circle:i0');
    await page.locator("#first .st-value-mark").last().click();
    await expect(page.getByRole("searchbox")).toBeFocused();
    await page.keyboard.press("Escape");
    expect(
        await f.evaluate(({ first, dates }) => {
            dates.dispose();
            return first.editor.commands.list().some(({ id }) => id === "due.edit");
        })
    ).toBe(false);
});

test("displaced, dismissed and disposed mounts cannot apply or take focus when loading finishes", async ({ page }) => {
    const f = await setup(page);
    await f.evaluate(({ first }) => {
        first.editor.commands.run("delayed");
        first.editor.commands.run("due.edit");
    });
    await expect(page.getByLabel("Due date")).toBeFocused();
    await page.keyboard.press("Escape");
    await f.evaluate(({ first }) => first.editor.commands.run("delayed"));
    const second = page.getByRole("textbox", { name: "second" });
    await page.locator("#second .st-viewport-row").first().click();
    await expect(second).toBeFocused();
    await f.evaluate(({ first, second, release }) => {
        first.editor.focus();
        first.editor.commands.run("delayed");
        first.editor.dispose();
        second.editor.focus();
        release();
    });
    expect(
        await f.evaluate(({ pending, exits, text }) => ({
            results: pending.map((session) => session.apply("late").status),
            exits,
            text: text()
        }))
    ).toEqual({ results: ["stale", "stale", "stale"], exits: [0, 1, 2], text: 'due = "2026-12-15"; circle:i0' });
    await expect(second).toBeFocused();
    await expect(page.locator(".st-value-editor")).toHaveCount(0);
});

test("refresh isolates a late preview from its replacement and another caller's marks", async ({ page }) => {
    const f = await setup(page);
    const marks = page.locator("#first .st-value-mark");
    await expect(marks).toHaveCount(3);
    await f.evaluate(({ delayed }) => delayed.refresh());
    await expect(marks.first().getByText("Preview 1")).toHaveCount(1);
    await f.evaluate(({ release }) => release());
    await expect(marks.getByText("Preview 0")).toHaveCount(0);
    await marks.first().click();
    await expect(page.locator(".st-value-editor input")).toHaveValue("0");
    expect(
        await f.evaluate(({ previews, delayed }) => {
            const before = previews.map((signal) => signal.aborted);
            delayed.dispose();
            return [before, previews.map((signal) => signal.aborted)];
        })
    ).toEqual([
        [true, false],
        [true, true]
    ]);
    await expect(marks).toHaveCount(2);
    await marks.last().click();
    await expect(page.getByRole("searchbox")).toBeFocused();
});

test("a mounted read-only caller cannot bypass edit permission", async ({ page }) => {
    const f = await setup(page, true);
    await f.evaluate(({ first, release }) => {
        first.editor.reveal({ line: 0, column: 10 }, { focus: true, select: true });
        first.editor.commands.run("delayed");
        release();
    });
    const field = page.locator(".st-value-editor input");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("3");
    expect(await f.evaluate(({ pending }) => pending[0]!.apply("bypass"))).toEqual({
        status: "refused",
        reason: "read-only"
    });
    await field.press("Escape");
    expect(await f.evaluate(({ exits, text }) => [exits, text()])).toEqual([[0], 'due = "2026-12-15"; circle:i0']);
});
