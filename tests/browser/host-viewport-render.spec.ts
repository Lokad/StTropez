import { snapshot, waitForReview } from "../helpers/host-page.ts";
import { test, expect } from "./fixtures.ts";

test(`review panes keep unchanged rows and click coordinates aligned after typing`, async ({ page }) => {
    await page.goto(`/hosts/plain/`);
    const line = "const sample = 123; // TODO",
        original = Array(60).fill(line).join("\r\n");
    await page.evaluate((value) => {
        const f = window.hostFixture,
            s = f.snapshot();
        f.editSource(s.source.revision, [{ from: 0, to: s.source.length, insert: value }]);
    }, original);
    await page.getByRole("button", { name: "Open source review", exact: true }).click();
    await waitForReview(page, 2);
    const input = page.getByRole("textbox", { name: "Primary source", exact: true });
    await input.press("Control+Home");
    await waitForReview(page, 2);
    const rows = ["Primary source", "Secondary source", "Comparison working source"].map((name) =>
        page.getByRole("region", { name, exact: true }).locator('.st-viewport-row[data-line="4"]')
    );
    const baseline = page
        .getByRole("region", { name: "Comparison baseline source", exact: true })
        .locator('.st-viewport-row[data-line="0"]')
        .first();
    const working = page.getByRole("textbox", { name: "Comparison working source", exact: true });
    await working.press("Control+Home");
    await working.press("ArrowRight");
    await waitForReview(page, 2);
    for (const row of rows) await expect(row).toHaveText(line);
    await expect(baseline).toHaveText("start");
    await input.press("Control+Home");
    await input.press("ArrowRight");
    await waitForReview(page, 2);
    await input.pressSequentially("q");
    await waitForReview(page, 2);
    const expected = original.slice(0, 1) + "q" + original.slice(1);
    expect(
        await page.evaluate((value) => {
            const f = window.hostFixture;
            return f.snapshot().source.length === value.length && f.range(0, value.length) === value;
        }, expected)
    ).toBe(true);
    for (const row of rows) await expect(row).toHaveText(line);
    await expect(baseline).toHaveText("start");
    for (const row of rows) await expect(row).toHaveAttribute("data-from", String(4 * (line.length + 2) + 1));
    await input.press("Control+z");
    await waitForReview(page, 2);
    for (const row of rows) await expect(row).toHaveAttribute("data-from", String(4 * (line.length + 2)));
    await input.press("Control+Shift+z");
    await waitForReview(page, 2);
    const primaryRow = rows[0]!;
    expect(
        await primaryRow.evaluate((row) => {
            const f = window.hostFixture,
                from = Number((row as HTMLElement).dataset.from);
            return f.selectSource("primary", f.snapshot().source.revision, { anchor: from + 2, head: from + 5 });
        })
    ).toBe(true);
    await waitForReview(page, 2);
    await expect(primaryRow.locator(".st-viewport-selected")).toHaveText("nst");
    expect(
        await primaryRow.evaluate((row) => {
            const f = window.hostFixture,
                from = Number((row as HTMLElement).dataset.from);
            return f.selectSource("primary", f.snapshot().source.revision, { anchor: from + 2, head: from + 2 });
        })
    ).toBe(true);
    await waitForReview(page, 2);
    await expect(primaryRow.locator(".st-viewport-selected")).toHaveCount(0);
    await expect(primaryRow).toHaveText(line);
    const hit = await primaryRow.evaluate((row) => {
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT),
            nodes: Text[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
        const locate = (offset: number) => {
            for (const node of nodes) {
                if (offset <= node.length) return { node, offset };
                offset -= node.length;
            }
            throw new Error("Missing visible offset.");
        };
        const a = locate(8),
            b = locate(9),
            range = document.createRange();
        range.setStart(a.node, a.offset);
        range.setEnd(b.node, b.offset);
        const r = range.getBoundingClientRect();
        return {
            x: r.left + r.width * 0.25,
            y: r.top + r.height * 0.5,
            offset: Number((row as HTMLElement).dataset.from) + 8
        };
    });
    await page.mouse.click(hit.x, hit.y);
    await waitForReview(page, 2);
    expect((await snapshot(page)).bindings.views.find((v) => v.id === "primary")!.selection).toMatchObject({
        anchor: hit.offset,
        head: hit.offset
    });
    await page.evaluate(() => window.hostFixture.dispose());
});

test(`bounded long-context reveal keeps the caret visible through clicking, typing and remount`, async ({ page }) => {
    await page.goto(`/hosts/plain/`);
    await page.getByRole("button", { name: "Open source review", exact: true }).click();
    await waitForReview(page, 2);
    const input = page.getByRole("textbox", { name: "Primary source", exact: true });
    // Match the reproduced editing session: focus precedes programmatic range setup.
    await input.focus();
    const measuredWidth = async () => {
        const { width, gutterWidth } = (await snapshot(page)).bindings.views.find((v) => v.id === "primary")!.metrics!
            .viewport;
        return width + gutterWidth;
    };
    const visible = (target = input) =>
        target.evaluate((node) => {
            const root = node.closest<HTMLElement>(".st-editor")!,
                caret = root.querySelector<HTMLElement>(".st-input-caret")!;
            const r = root.getBoundingClientRect(),
                c = caret.getBoundingClientRect();
            return (
                !caret.hidden &&
                c.left >= r.left &&
                c.left < r.left + root.clientWidth &&
                c.top >= r.top &&
                c.top < r.top + root.clientHeight
            );
        });
    for (const original of ["x".repeat(4096), "\t".repeat(4096), "\t中e\u0301".repeat(1024)]) {
        await input.focus();
        await page.evaluate((text) => {
            const f = window.hostFixture,
                s = f.snapshot();
            f.editSource(s.source.revision, [{ from: 0, to: s.source.length, insert: text }]);
            f.selectSource("primary", f.snapshot().source.revision, { anchor: 2047, head: 2047 });
        }, original);
        await input.press("ArrowRight");
        await waitForReview(page, 2);
        await expect.poll(visible).toBe(true);
        expect((await snapshot(page)).bindings.views.find((v) => v.id === "primary")!.selection).toMatchObject({
            anchor: 2048,
            head: 2048
        });
        await page.getByRole("region", { name: "Primary source", exact: true }).scrollIntoViewIfNeeded();
        await waitForReview(page, 2);
        const point = await input.evaluate((node) => {
            const r = node.closest(".st-editor")!.querySelector(".st-input-caret")!.getBoundingClientRect();
            return { x: r.left - 0.25, y: r.top + r.height / 2 };
        });
        expect(point.y).toBeGreaterThanOrEqual(0);
        expect(point.y).toBeLessThan(page.viewportSize()!.height);
        await page.mouse.click(point.x, point.y);
        await waitForReview(page, 2);
        await expect(input).toBeFocused();
        expect((await snapshot(page)).bindings.views.find((v) => v.id === "primary")!.selection).toMatchObject({
            anchor: 2048,
            head: 2048
        });
        const beforeLayout = await snapshot(page),
            primary = beforeLayout.bindings.views.find((v) => v.id === "primary")!;
        await input.evaluate((node) => {
            const root = node.closest<HTMLElement>(".st-editor")!;
            root.style.width = "160px";
            root.style.setProperty("--st-font-size", "20px");
        });
        await expect.poll(measuredWidth).toBe(160);
        await waitForReview(page, 2);
        await expect.poll(visible).toBe(true);
        const resized = await snapshot(page);
        expect(resized.source).toEqual(beforeLayout.source);
        expect(resized.history).toEqual(beforeLayout.history);
        expect(resized.bindings.views.map((v) => v.selectionSet)).toEqual(
            beforeLayout.bindings.views.map((v) => v.selectionSet)
        );
        expect(resized.bindings.comparison!.selectionSet).toEqual(beforeLayout.bindings.comparison!.selectionSet);
        expect(resized.bindings.comparison!.baseline).toEqual(beforeLayout.bindings.comparison!.baseline);
        expect(resized.bindings.views.find((v) => v.id === "secondary")!.metrics!.viewport.scrollLeft).toBe(
            beforeLayout.bindings.views.find((v) => v.id === "secondary")!.metrics!.viewport.scrollLeft
        );
        await page.getByRole("region", { name: "Primary source", exact: true }).scrollIntoViewIfNeeded();
        await waitForReview(page, 2);
        const resizedPoint = await input.evaluate((node) => {
            const r = node.closest(".st-editor")!.querySelector(".st-input-caret")!.getBoundingClientRect();
            return { x: r.left - 0.25, y: r.top + r.height / 2 };
        });
        expect(resizedPoint.y).toBeGreaterThanOrEqual(0);
        expect(resizedPoint.y).toBeLessThan(page.viewportSize()!.height);
        await page.mouse.click(resizedPoint.x, resizedPoint.y);
        await waitForReview(page, 2);
        await expect(input).toBeFocused();
        expect((await snapshot(page)).bindings.views.find((v) => v.id === "primary")!.selection.head).toBe(2048);
        const beforePendingLayout = await snapshot(page);
        await input.evaluate((node) => {
            const root = node.closest<HTMLElement>(".st-editor")!;
            // The viewport queues its caret callback before this host layout change.
            const stop = window.hostFixture.onSourceRender("primary", () => {
                stop();
                root.style.width = "140px";
                root.style.setProperty("--st-font-size", "24px");
            });
            window.hostFixture.setSourceReadOnly(true);
        });
        await expect.poll(measuredWidth).toBe(140);
        await waitForReview(page, 2);
        await expect.poll(visible).toBe(true);
        await expect(input).toBeFocused();
        await input.pressSequentially("Q");
        await waitForReview(page, 2);
        const afterPendingLayout = await snapshot(page);
        expect(afterPendingLayout.source).toEqual(beforePendingLayout.source);
        expect(afterPendingLayout.history).toEqual(beforePendingLayout.history);
        expect(afterPendingLayout.bindings.views.map((v) => v.selectionSet)).toEqual(
            beforePendingLayout.bindings.views.map((v) => v.selectionSet)
        );
        expect(await page.evaluate(() => window.hostFixture.range(2047, 2049))).toBe(original.slice(2047, 2049));
        await page.evaluate(() => window.hostFixture.setSourceReadOnly(false));
        await waitForReview(page, 2);
        // A host control can own focus while an editor changes size; that editor must not pan.
        await page.getByRole("textbox", { name: "Configuration path", exact: true }).focus();
        await waitForReview(page, 2);
        const inactiveLeft = (await snapshot(page)).bindings.views.find((v) => v.id === "primary")!.metrics!.viewport
            .scrollLeft;
        await input.evaluate((node) => {
            const root = node.closest<HTMLElement>(".st-editor")!;
            root.style.width = "180px";
            root.style.setProperty("--st-font-size", "18px");
        });
        await expect.poll(measuredWidth).toBe(180);
        await waitForReview(page, 2);
        expect(
            (await snapshot(page)).bindings.views.find((v) => v.id === "primary")!.metrics!.viewport.scrollLeft
        ).toBe(inactiveLeft);
        await expect(page.getByRole("textbox", { name: "Configuration path", exact: true })).toBeFocused();
        await input.evaluate((node) => (node as HTMLElement).focus({ preventScroll: true }));
        // A deliberately offscreen caret must not pull manual scrolling back during a later resize.
        await input.evaluate((node) => {
            node.closest<HTMLElement>(".st-editor")!.scrollLeft = 0;
        });
        await expect
            .poll(
                async () =>
                    (await snapshot(page)).bindings.views.find((v) => v.id === "primary")!.metrics!.viewport.scrollLeft
            )
            .toBe(0);
        await waitForReview(page, 2);
        expect(await visible()).toBe(false);
        await input.evaluate((node) => {
            const root = node.closest<HTMLElement>(".st-editor")!;
            root.style.width = "220px";
            root.style.setProperty("--st-font-size", "16px");
        });
        await expect.poll(measuredWidth).toBe(220);
        await waitForReview(page, 2);
        expect(
            (await snapshot(page)).bindings.views.find((v) => v.id === "primary")!.metrics!.viewport.scrollLeft
        ).toBe(0);
        expect(await visible()).toBe(false);
        expect((await snapshot(page)).bindings.views.find((v) => v.id === "primary")!.selectionSet).toEqual(
            primary.selectionSet
        );
        await input.evaluate((node) => {
            const root = node.closest<HTMLElement>(".st-editor")!;
            root.style.width = "";
            root.style.removeProperty("--st-font-size");
        });
        await input.press("Control+End");
        await waitForReview(page, 2);
        await expect.poll(visible).toBe(true);
        await input.pressSequentially("z");
        await waitForReview(page, 2);
        await expect.poll(visible).toBe(true);
        expect(await page.evaluate((n) => window.hostFixture.range(0, n), original.length + 1)).toBe(original + "z");
        await input.press("Control+z");
        await waitForReview(page, 2);
        await expect.poll(visible).toBe(true);
        expect(await page.evaluate((n) => window.hostFixture.range(0, n), original.length)).toBe(original);
        const before = await snapshot(page);
        await page.evaluate(() => window.hostFixture.unmount());
        await page.evaluate(() => window.hostFixture.mount());
        await waitForReview(page, 2);
        await input.focus();
        await expect.poll(visible).toBe(true);
        const after = await snapshot(page);
        expect(after.history).toEqual(before.history);
        expect(after.bindings.views.map((v) => v.selection)).toEqual(before.bindings.views.map((v) => v.selection));
        expect(after.bindings.views.find((v) => v.id === "primary")!.metrics!.viewport.scrollLeft).toBe(
            before.bindings.views.find((v) => v.id === "primary")!.metrics!.viewport.scrollLeft
        );
        await page.evaluate(() => window.hostFixture.unmount());
        await page.evaluate(() => {
            const f = window.hostFixture;
            f.editSource(f.snapshot().source.revision, [{ from: 0, to: 0, insert: "q" }]);
            f.editSource(f.snapshot().source.revision, [{ from: 0, to: 1, insert: "r" }]);
        });
        const detachedHistory = (await snapshot(page)).history;
        await page.evaluate(() => window.hostFixture.mount());
        await waitForReview(page, 2);
        await input.evaluate((node) => node.focus({ preventScroll: true }));
        await expect.poll(() => visible()).toBe(true);
        expect((await snapshot(page)).bindings.views.find((v) => v.id === "primary")!.selection).toMatchObject({
            anchor: 4097,
            head: 4097
        });
        expect((await snapshot(page)).history).toEqual(detachedHistory);
        await input.pressSequentially("z");
        await waitForReview(page, 2);
        await input.press("Control+z");
        await waitForReview(page, 2);
        expect(await page.evaluate((n) => window.hostFixture.range(0, n), original.length + 1)).toBe("r" + original);
        const comparison = page.getByRole("textbox", { name: "Comparison working source", exact: true });
        await comparison.evaluate((node) => node.focus({ preventScroll: true }));
        await comparison.press("Control+End");
        await waitForReview(page, 2);
        await expect.poll(() => visible(comparison)).toBe(true);
        await page.evaluate(() => window.hostFixture.unmount());
        await page.evaluate(() => {
            const f = window.hostFixture;
            f.editSource(f.snapshot().source.revision, [{ from: 0, to: 0, insert: "s" }]);
        });
        const comparisonHistory = (await snapshot(page)).history;
        await page.evaluate(() => window.hostFixture.mount());
        await waitForReview(page, 2);
        await comparison.evaluate((node) => node.focus({ preventScroll: true }));
        await expect.poll(() => visible(comparison)).toBe(true);
        expect((await snapshot(page)).bindings.comparison!.selection).toMatchObject({ anchor: 4098, head: 4098 });
        expect((await snapshot(page)).history).toEqual(comparisonHistory);
        await comparison.pressSequentially("z");
        await waitForReview(page, 2);
        await comparison.press("Control+z");
        await waitForReview(page, 2);
        expect(await page.evaluate((n) => window.hostFixture.range(0, n), original.length + 2)).toBe("sr" + original);
    }
    await page.evaluate(() => window.hostFixture.dispose());
});
