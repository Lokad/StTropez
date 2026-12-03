import { mountShadowEditor, shadowText } from "./shadow-editor.ts";
import { isolatedTest, ready, test, expect } from "./fixtures.ts";
import type { Page } from "@playwright/test";
import { recordTypedText } from "../helpers/typed-text.ts";

test("edit intents belong to the source pane and expire with their observer or mount", async ({ page }) => {
    const result = await page.evaluate(() => {
        const f = window.editingFixture,
            primary = document.querySelector<HTMLTextAreaElement>("#primary textarea")!;
        const secondary = document.querySelector<HTMLTextAreaElement>("#secondary textarea")!;
        const field = document.createElement("textarea");
        document.body.append(field);
        const kinds: string[] = [],
            abort = new AbortController();
        let compositionAtStart: boolean | undefined;
        const registration = f.onEditIntent((kind) => {
            kinds.push(kind);
            if (kind === "compositionstart") compositionAtStart = f.snapshot().primary.input === "composing";
        });
        const cut = (node: HTMLElement) =>
            node.dispatchEvent(new ClipboardEvent("cut", { bubbles: true, cancelable: true }));
        cut(field);
        cut(secondary);
        cut(primary);
        primary.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true }));
        primary.dispatchEvent(new CompositionEvent("compositionstart"));
        primary.dispatchEvent(
            new InputEvent("beforeinput", { inputType: "insertCompositionText", data: "a", isComposing: true })
        );
        primary.dispatchEvent(new CompositionEvent("compositionend"));
        registration();
        cut(primary);
        f.onEditIntent((kind) => kinds.push("aborted " + kind), abort.signal);
        abort.abort();
        cut(primary);
        f.onEditIntent((kind) => kinds.push("disposed " + kind));
        f.dispose();
        cut(primary);
        field.remove();
        return { kinds, compositionAtStart };
    });
    expect(result).toEqual({ kinds: ["cut", "paste", "compositionstart", "beforeinput"], compositionAtStart: false });
});

const state = (page: Page) => page.evaluate(() => window.editingFixture.snapshot());
test.beforeEach(async ({ page }) => {
    await page.goto("/editing/");
    await ready(page);
});

test("a typed multi-character opener leaves its closer as ordinary editable text", async ({ page }) => {
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.setText("");
        f.configure({
            language: {
                pairs: [
                    { open: "*", close: "]" },
                    { open: "/*", close: "]" }
                ]
            }
        });
        f.focus("primary");
    });
    const source = page.locator("#primary textarea");
    await source.pressSequentially("/*");
    await expect(source).toHaveValue("/*]");
    await source.press("Backspace");
    await expect(source).toHaveValue("/]");
    await source.press("ControlOrMeta+z");
    await source.pressSequentially("]");
    await expect(source).toHaveValue("/*]]");
});
test("closing a host dialog restores the selection for typing and immediate commands", async ({ page }) => {
    const source = page.locator("#primary textarea");
    await page.evaluate(() => window.editingFixture.setText("old source"));
    await source.fill("one\ntwo\nthree");
    expect(await page.evaluate(() => window.editingFixture.snapshot().document!.length)).toBe(13);
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.selections([{ anchor: 7, head: 4 }]);
        const dialog = document.createElement("dialog"),
            field = document.createElement("input");
        dialog.append(field);
        document.body.append(dialog);
        dialog.showModal();
    });
    await page.keyboard.press("Escape");
    await expect(source).toBeFocused();
    await page.keyboard.type("X");
    expect(await page.evaluate(() => window.editingFixture.range(0, 11))).toBe("one\nX\nthree");
    await source.press("Control+z");
    const text = await page.evaluate(() => {
        const f = window.editingFixture;
        const dialog = document.querySelector("dialog")!;
        f.selections([{ anchor: 5, head: 5 }]);
        dialog.showModal();
        dialog.close();
        f.command("insert-line-below");
        dialog.remove();
        return f.range(0, f.snapshot().document!.length);
    });
    expect(text).toBe("one\ntwo\n\nthree");
});

test("whole-file edits and history keep both panes on their own visible lines", async ({ page }) => {
    const lines = Array.from({ length: 120 }, (_, i) => `row ${i + 1} abcdef\n`);
    const original = lines.join(""),
        replacement = original.replace("row 55 abcdef", "row 55 longer replacement");
    await page.evaluate((text) => {
        const f = window.editingFixture;
        f.setText(text);
        for (const [pane, row] of [
            ["primary", "row 27"],
            ["secondary", "row 84"]
        ] as const) {
            const head = text.indexOf(row) + 2;
            f.select(pane, { anchor: head, head });
        }
    }, original);
    await ready(page);
    const positions = () =>
        page.locator(".st-editor").evaluateAll((editors) =>
            editors.map((editor) => {
                const top = editor.getBoundingClientRect().top;
                const row = Array.from(editor.querySelectorAll(".st-viewport-row")).find(
                    (el) => el.getBoundingClientRect().bottom > top
                );
                return { top: editor.scrollTop, row: row?.textContent };
            })
        );
    const before = await positions();
    expect(before).toHaveLength(2);
    expect(before.every((pane) => pane.top > 0 && pane.row)).toBe(true);
    await page.evaluate(
        ({ length, replacement }) => window.editingFixture.edit([{ from: 0, to: length, insert: replacement }]),
        { length: original.length, replacement }
    );
    for (const action of ["edit", "undo", "redo"] as const) {
        if (action !== "edit") await page.evaluate((action) => window.editingFixture.history(action), action);
        await ready(page);
        const current = action === "undo" ? original : replacement,
            snapshot = await state(page);
        expect(await positions()).toEqual(before);
        expect(snapshot.primary.selection.head).toBe(current.indexOf("row 27") + 2);
        expect(snapshot.secondary.selection.head).toBe(current.indexOf("row 84") + 2);
    }
});

test("Undo groups a leading space with its word and keeps a run of spaces separate", async ({ page }) => {
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.setText("");
        f.focus("primary");
    });
    const row = page.locator("#primary .st-viewport-row").first();
    await page.keyboard.type("abc def  ghi");
    for (const expected of ["abc def  ", "abc def", "abc", ""]) {
        await page.keyboard.press("Control+z");
        await expect(row).toHaveJSProperty("textContent", expected);
    }
    await page.keyboard.press("Control+Shift+z");
    await page.keyboard.press("End");
    await page.keyboard.type("d");
    await page.keyboard.press("Control+z");
    await expect(row).toHaveJSProperty("textContent", "abc");
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.setText("w".repeat(200_000));
        f.selections([{ anchor: 0, head: 0 }]);
        f.focus("primary");
    });
    await page.keyboard.press("Control+ArrowRight");
    expect((await state(page)).primary.selection.head).toBe(200_000);
    await page.keyboard.type("abc def");
    await ready(page);
    await page.keyboard.press("Control+z");
    await ready(page);
    expect(
        await page.evaluate(() => {
            const f = window.editingFixture;
            return f.range(200_000, f.snapshot().document!.length);
        })
    ).toBe("abc");
});

test("trusted replacement input preserves UTF-16 selection across a surrogate pair", async ({ page }) => {
    await page.evaluate(() => window.editingFixture.setText("a😀b"));
    await ready(page);
    const input = page.getByRole("textbox", { name: "Primary source", exact: true });
    await input.focus();
    await input.evaluate((node) => {
        const input = node as HTMLTextAreaElement;
        input.setSelectionRange(1, 3);
        for (const type of ["beforeinput", "input"])
            input.addEventListener(
                type,
                (event) => {
                    input.setAttribute(`data-${type}-trusted`, String(event.isTrusted));
                },
                { once: true }
            );
    });
    await input.press("x");
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(0, 3))).toBe("axb");
    expect((await state(page)).primary.selection).toMatchObject({ anchor: 2, head: 2 });
    expect(
        await input.evaluate((node) => [
            (node as HTMLTextAreaElement).selectionStart,
            (node as HTMLTextAreaElement).selectionEnd
        ])
    ).toEqual([2, 2]);
    for (const type of ["beforeinput", "input"]) await expect(input).toHaveAttribute(`data-${type}-trusted`, "true");
});

test("an input failure reports unapplied text once and leaves the editor usable", async ({ page }) => {
    const text = "abcdefghij\n".repeat(80);
    const input = page.getByRole("textbox", { name: "Primary source", exact: true });
    for (const error of ["language", "transform", "completion"] as const) {
        await page.evaluate((text) => {
            const fixture = window.editingFixture;
            fixture.setText(text);
            fixture.selections(Array.from({ length: 33 }, (_, i) => ({ anchor: i * 11 + 10, head: i * 11 + 10 })));
        }, text);
        await ready(page);
        await input.focus();
        const before = await state(page);
        if (error === "language") {
            await page.evaluate(() => {
                window.editingFixture.configure({
                    language: {
                        allowPair: () => {
                            throw new Error("Fixture language failure");
                        }
                    }
                });
            });
            await input.press("(");
        } else {
            await page.evaluate((error) => {
                const fixture = window.editingFixture;
                const stop = fixture.registerEditTransform((edit) => {
                    stop();
                    if (error === "transform") throw new Error("Fixture transform failure");
                    return {
                        ...edit,
                        complete: () => {
                            throw new Error("Fixture completion failure");
                        }
                    };
                });
            }, error);
            await page.keyboard.insertText("typed");
        }
        await ready(page);
        const failed = await state(page);
        expect(failed.conflicts).toHaveLength(before.conflicts.length + 1);
        expect(failed.conflicts.at(-1)).toMatchObject({
            reason: "command-failed",
            error: "Fixture " + error + " failure"
        });
        const recover = await page.evaluate((i) => window.editingFixture.conflictText(i), before.conflicts.length);
        expect(recover).toBe(error === "transform" ? "typed" : error === "language" ? "(" : "");
        expect(failed.document!.revision).toBe(before.document!.revision + Number(error === "completion"));
        if (error === "completion") expect(failed.document!.length).toBe(text.length + 33 * "typed".length);
        await page.evaluate(() => {
            window.editingFixture.configure({ language: {} });
            window.editingFixture.select("primary", { anchor: 0, head: 0 });
        });
        await input.pressSequentially("after");
        await ready(page);
        expect(await page.evaluate(() => window.editingFixture.range(0, 5))).toBe("after");
        expect((await state(page)).conflicts).toEqual(failed.conflicts);
    }
});

test("read-only Tab traverses surrounding host controls in both directions", async ({ page }) => {
    await page.goto("/editing/?readonly");
    await ready(page);
    await page.evaluate(() => {
        const root = document.querySelector("#primary .st-editor")!;
        const before = document.createElement("button"),
            after = document.createElement("button");
        before.textContent = "Before source";
        after.textContent = "After source";
        root.before(before);
        root.after(after);
    });
    const source = page.getByRole("textbox", { name: "Primary source", exact: true });
    await source.press("Tab");
    await expect(page.getByRole("button", { name: "After source", exact: true })).toBeFocused();
    await source.press("Shift+Tab");
    await expect(page.getByRole("button", { name: "Before source", exact: true })).toBeFocused();
});

test("indent and newline can be rebound while unbound Tab traverses and native line breaks still edit", async ({
    page
}) => {
    const input = page.locator("#primary textarea");
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.setText("ab");
        f.select("primary", { anchor: 0, head: 0 });
        const button = document.createElement("button");
        button.textContent = "After source";
        document.querySelector("#primary .st-editor")!.after(button);
        for (const key of ["Tab", "Shift+Tab", "Enter", "Shift+Enter"]) f.keymap.unbind(key);
        f.keymap.bind("F7", "indent");
        f.keymap.bind("F8", "outdent");
        f.keymap.bind("F9", "newline");
    });
    const text = () =>
        page.evaluate(() => {
            const f = window.editingFixture;
            return f.range(0, f.snapshot().document!.length);
        });
    await input.press("Tab");
    await expect(page.getByRole("button", { name: "After source" })).toBeFocused();
    await input.press("Enter");
    await input.press("Shift+Enter");
    expect(await text()).toBe("ab");
    await input.press("F7");
    expect(await text()).toBe("    ab");
    await input.press("F8");
    expect(await text()).toBe("ab");
    await input.press("F9");
    expect(await text()).toBe("\nab");
    await input.evaluate((node) =>
        node.dispatchEvent(
            new InputEvent("beforeinput", { inputType: "insertLineBreak", cancelable: true, bubbles: true })
        )
    );
    expect(await text()).toBe("\n\nab");
});

test("Apple caret chords navigate the document and full line beyond native input context", async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "MacIntel" }));
    await page.reload();
    await ready(page);
    const text = "one\n" + "x".repeat(4000) + "\n" + "tail\n".repeat(1000);
    await page.evaluate((text) => {
        window.editingFixture.setText(text);
        window.editingFixture.select("primary", { anchor: 2004, head: 2004 });
    }, text);
    await ready(page);
    const source = page.getByRole("textbox", { name: "Primary source", exact: true });
    for (const [key, anchor, head] of [
        ["Meta+ArrowLeft", 4, 4],
        ["Meta+Shift+ArrowRight", 4, 4004],
        ["Meta+ArrowDown", text.length, text.length],
        ["Meta+Shift+ArrowUp", text.length, 0]
    ] as const) {
        await source.press(key);
        await ready(page);
        expect((await state(page)).primary.selection).toMatchObject({ anchor, head });
    }
    await source.press("Meta+ArrowUp");
    await ready(page);
    await source.press("Alt+Shift+ArrowRight");
    await ready(page);
    expect((await state(page)).primary.selection).toMatchObject({ anchor: 0, head: 3 });
    await source.press("Alt+Backspace");
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(0, 2))).toBe("\nx");
});

test("a composition confirmation key leaves the following Enter available for a newline", async ({ page }) => {
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.setText("a");
        f.select("primary", { anchor: 1, head: 1 });
        f.configure({ language: { enter: "keep" } });
    });
    await ready(page);
    const source = page.getByRole("textbox", { name: "Primary source", exact: true });
    expect(
        await source.evaluate((node) => {
            node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
            node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
            const event = new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true });
            node.dispatchEvent(event);
            return event.defaultPrevented;
        })
    ).toBe(false);
    expect(
        await page.evaluate(() => window.editingFixture.range(0, window.editingFixture.snapshot().document!.length))
    ).toBe("a");
    await source.press("Enter");
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(0, 2))).toBe("a\n");
});

test("typing, newline, paste and history keep a visible caret in place on both scroll axes", async ({ page }) => {
    const source = page.getByRole("textbox", { name: "Primary source", exact: true });
    await page.evaluate(() => window.editingFixture.setText((" ".repeat(60) + "x".repeat(340) + "\n").repeat(1000)));
    await ready(page);
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.configure({ language: { enter: "keep" } });
        const offset = 500 * 401 + 80;
        f.selections([{ anchor: offset, head: offset }]);
        f.focus("primary");
        const root = document.querySelector<HTMLElement>("#primary .st-viewport")!;
        root.scrollTop = f.snapshot().primary.viewport.lineHeight * 498;
        root.scrollLeft = 250;
        root.dispatchEvent(new Event("scroll"));
    });
    const settled = async () => {
        await ready(page);
        return page.evaluate(() => {
            const s = window.editingFixture.snapshot().primary;
            return { top: s.viewport.scrollTop, left: s.viewport.scrollLeft };
        });
    };
    const before = await settled();
    expect(before.top).toBeGreaterThan(1000);
    expect(before.left).toBe(250);
    const unchanged = async () => {
        expect(await settled()).toEqual(before);
        expect(
            await page.evaluate(() => {
                const f = window.editingFixture,
                    s = f.snapshot().primary,
                    point = f.coords(s.selection.head, s.selection.headAffinity);
                const box = document.querySelector("#primary .st-viewport")!.getBoundingClientRect();
                return (
                    !!point &&
                    point.top >= box.top &&
                    point.top + point.height <= box.bottom &&
                    point.left >= box.left &&
                    point.left <= box.right
                );
            })
        ).toBe(true);
    };
    await source.press("x");
    await unchanged();
    await source.press("Enter");
    await unchanged();
    await source.evaluate((node) => {
        const event = new ClipboardEvent("paste", {
            clipboardData: new DataTransfer(),
            bubbles: true,
            cancelable: true
        });
        event.clipboardData!.setData("text/plain", "p");
        node.dispatchEvent(event);
    });
    await unchanged();
    for (const key of ["Control+z", "Control+z", "Control+y", "Control+y"]) {
        await source.press(key);
        await unchanged();
    }
});

test("captured host insertion uses the input transform once and expires before later typing", async ({ page }) => {
    const events = await recordTypedText(page);
    await page.evaluate(() => {
        window.editingFixture.setText("abc");
        window.editingFixture.selections(
            [
                { anchor: 0, head: 0 },
                { anchor: 2, head: 1 }
            ],
            1
        );
    });
    await ready(page);
    expect(
        await page.evaluate(() => {
            const f = window.editingFixture,
                completions: boolean[] = [];
            const invalid = f.captureInsertion()!;
            let rejected = false;
            try {
                invalid.insert(["only one"]);
            } catch (error) {
                rejected = error instanceof TypeError;
            }
            const empty = f.captureInsertion()!.insert(["", ""]);
            const stop = f.registerEditTransform((plan) => ({
                ...plan,
                edits: plan.edits.map((edit) => ({ ...edit, insert: edit.insert.toUpperCase() })),
                complete: (applied) => completions.push(applied)
            }));
            const capture = f.captureInsertion()!,
                pending = f.snapshot().primary.input === "host-insertion",
                settledDuringCapture = f.settled;
            const inserted = capture.insert(["y", "x"]),
                again = capture.insert("late");
            stop();
            return {
                rejected,
                invalidAborted: invalid.signal.aborted,
                empty,
                pending,
                settledDuringCapture,
                inserted,
                again,
                completions,
                aborted: capture.signal.aborted,
                text: f.range(0, 4),
                pendingAfter: f.snapshot().primary.input === "host-insertion"
            };
        })
    ).toEqual({
        rejected: true,
        invalidAborted: true,
        empty: false,
        pending: true,
        settledDuringCapture: false,
        inserted: true,
        again: false,
        completions: [true],
        aborted: true,
        text: "YaXc",
        pendingAfter: false
    });
    await page.getByRole("textbox", { name: "Primary source", exact: true }).press("Control+z");
    await ready(page);
    const pending = await page.evaluateHandle(() => {
        const f = window.editingFixture;
        f.select("primary", { anchor: 1, head: 2 });
        const old = f.captureInsertion()!,
            next = f.captureInsertion()!;
        const superseded = old.signal.aborted && !old.insert("late");
        return { superseded, next };
    });
    const source = page.getByRole("textbox", { name: "Primary source", exact: true });
    await source.press("F8");
    expect(await pending.evaluate(({ next }) => next.isCurrent())).toBe(true);
    await source.press("q");
    await ready(page);
    expect(
        await pending.evaluate(({ superseded, next }) => ({
            superseded,
            aborted: next.signal.aborted,
            late: next.insert("late"),
            text: window.editingFixture.range(0, 3),
            pending: window.editingFixture.snapshot().primary.input === "host-insertion"
        }))
    ).toEqual({ superseded: true, aborted: true, late: false, text: "aqc", pending: false });
    await pending.dispose();
    const release = await page.evaluateHandle(() => {
        const f = window.editingFixture,
            selectionSet = f.snapshot().primary.viewport.selectionSet;
        if (!selectionSet) throw new Error("Expected the primary editor's current selections.");
        return f.registerEditTransform(() => ({ edits: [], selectionSet }));
    });
    await source.press("x");
    await release.evaluate((stop) => stop());
    await release.dispose();
    expect(await events.evaluate((list) => list.map((event) => event.text))).toEqual(["q"]);
});

test("typing in the middle of a document groups undo and redo", async ({ page }) => {
    await page.evaluate(() => {
        window.editingFixture.select("primary", { anchor: 120_000, head: 120_000 });
        window.editingFixture.focus("primary");
    });
    await ready(page);
    await page.keyboard.type("xyz");
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(120_000, 120_003))).toBe("xyz");
    expect(await state(page)).toMatchObject({
        document: { revision: 3, length: 240_003 },
        primary: { selection: { anchor: 120_003, head: 120_003 } },
        secondary: { selection: { anchor: 0, head: 0 } },
        history: { undoDepth: 1 }
    });
    const nativeInput = page.getByRole("textbox", { name: "Primary source", exact: true });
    expect((await nativeInput.inputValue()).length).toBeLessThan(2600);
    await page.keyboard.press("ControlOrMeta+z");
    await ready(page);
    expect(await state(page)).toMatchObject({
        document: { length: 240_000 },
        primary: { selection: { head: 120_000 } }
    });
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(120_000, 120_003))).toBe("xyz");
    await page.keyboard.press("ControlOrMeta+a");
    expect((await nativeInput.inputValue()).length).toBe(1);
    await page.keyboard.type("replacement");
    await ready(page);
    expect((await state(page)).document).toMatchObject({ length: 11 });
    expect(await page.evaluate(() => window.editingFixture.range(0, 11))).toBe("replacement");
    await page.keyboard.press("ControlOrMeta+z");
    await ready(page);
    expect((await state(page)).document!.length).toBe(240_003);
});

test("a read-only view keeps bounded navigation and Find while its peer retains editing authority", async ({
    page
}) => {
    await page.goto("/editing/?readonly");
    await ready(page);
    const reader = page.getByRole("textbox", { name: "Primary source", exact: true }),
        peer = page.getByRole("textbox", { name: "Secondary source", exact: true });
    await expect(reader).toHaveJSProperty("readOnly", true);
    await expect(peer).toHaveJSProperty("readOnly", false);
    const initial = await state(page);
    await reader.press("ControlOrMeta+End");
    expect((await state(page)).primary.selection.head).toBe(240_000);
    await reader.press("ControlOrMeta+a");
    for (const key of ["Backspace", "Delete", "Tab", "ControlOrMeta+z", "ControlOrMeta+Shift+z"])
        await reader.press(key);
    await reader.pressSequentially("blocked");
    await ready(page);
    expect((await state(page)).document).toEqual(initial.document);
    expect((await state(page)).history).toEqual(initial.history);
    expect((await state(page)).primary.viewport.rows).toBeLessThan(100);
    await page.evaluate(() => window.editingFixture.setText("alpha\r\nbeta alpha"));
    await ready(page);
    await reader.press("ControlOrMeta+h");
    const query = page.getByRole("textbox", { name: "Find text" });
    await query.fill("alpha");
    await expect(page.getByRole("button", { name: "Replace all", exact: true })).toBeDisabled();
    await query.press("Enter");
    await query.press("Escape");
    const before = await state(page);
    await reader.evaluate((node) => {
        const input = node as HTMLTextAreaElement;
        for (const type of ["cut", "paste", "copy"]) {
            const data = new DataTransfer();
            data.setData("text/plain", type === "copy" ? "" : "blocked");
            const event = new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true });
            input.dispatchEvent(event);
            if (type === "copy" && event.clipboardData!.getData("text/plain") !== "alpha")
                throw new Error("Read-only selection copy failed");
        }
        for (const inputType of ["insertText", "historyUndo", "historyRedo", "deleteContentBackward"]) {
            const event = new InputEvent("beforeinput", {
                inputType,
                data: "blocked",
                bubbles: true,
                cancelable: true
            });
            input.dispatchEvent(event);
            if (!event.defaultPrevented) throw new Error("Read-only beforeinput was not refused");
        }
        // A noncancelable native change must still fail at the model commit boundary.
        input.setRangeText("blocked", input.selectionStart, input.selectionEnd, "end");
        input.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
        input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        input.setRangeText("ê", input.selectionStart, input.selectionEnd, "end");
        input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "ê" }));
        const data = new DataTransfer();
        data.setData("text/plain", "blocked");
        for (const type of ["dragenter", "dragover", "drop"])
            input.parentElement!.dispatchEvent(
                new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
            );
    });
    await ready(page);
    expect((await state(page)).document).toEqual(before.document);
    expect((await state(page)).history).toEqual(before.history);
    expect(await page.evaluate(() => window.editingFixture.range(0, 17))).toBe("alpha\r\nbeta alpha");
    expect((await state(page)).conflicts.slice(-2).map((c) => c.reason)).toEqual(["read-only", "read-only"]);
    await page.evaluate(() => window.editingFixture.select("primary", { anchor: 0, head: 5 }));
    await ready(page);
    const transfer = await reader.evaluate((node) => {
        const root = node.parentElement!,
            selected = root.querySelector(".st-viewport-selected")!,
            rect = selected.getBoundingClientRect();
        selected.dispatchEvent(
            new PointerEvent("pointerdown", {
                bubbles: true,
                pointerId: 77,
                pointerType: "mouse",
                button: 0,
                clientX: rect.left + 1,
                clientY: rect.top + rect.height / 2
            })
        );
        const data = new DataTransfer();
        Object.defineProperty(data, "effectAllowed", { value: "uninitialized", writable: true });
        const start = new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: data });
        root.dispatchEvent(start);
        const target = document.querySelector("#secondary .st-editor")!,
            box = target.getBoundingClientRect();
        for (const type of ["dragover", "drop"])
            target.dispatchEvent(
                new DragEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    dataTransfer: data,
                    clientX: box.left + 15,
                    clientY: box.top + 15
                })
            );
        document.dispatchEvent(new Event("dragend"));
        return { refused: start.defaultPrevented, effect: data.effectAllowed };
    });
    expect(transfer).toEqual({ refused: false, effect: "copy" });
    await ready(page);
    expect((await state(page)).document!.length).toBe(before.document!.length + 5);
    await peer.press("ControlOrMeta+z");
    await ready(page);
    expect((await state(page)).document!.length).toBe(before.document!.length);
    await peer.press("ControlOrMeta+Home");
    await peer.pressSequentially("!");
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(0, 6))).toBe("!alpha");
    const edited = await state(page);
    await reader.press("ControlOrMeta+z");
    await ready(page);
    expect((await state(page)).document).toEqual(edited.document);
    expect((await state(page)).history).toEqual(edited.history);
    await peer.press("ControlOrMeta+z");
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(0, 5))).toBe("alpha");
    await reader.press("Escape");
    await reader.press("Tab");
    await expect(peer).toBeFocused();
    await page.evaluate(() => window.editingFixture.dispose());
    expect((await state(page)).diagnostics).toMatchObject({ documents: 0, views: 0, leases: 0, subscriptions: 0 });
});

test("measured tab/CJK/cluster coordinates drive pointer selection and whole-grapheme deletion", async ({ page }) => {
    await page.evaluate(() => window.editingFixture.setText("a\t界é👩‍💻z\r\nsecond"));
    await ready(page);
    const points = await page.evaluate(() =>
        [1, 2, 3, 4, 5, 10, 11].map((offset) => window.editingFixture.coords(offset)!)
    );
    expect(points[1]!.left - points[0]!.left).toBeGreaterThan(points[2]!.left - points[1]!.left);
    expect(points[3]!.offset).toBe(5); // A caret inside a combining sequence snaps to its boundary.
    for (const point of points)
        expect(await page.evaluate((p) => window.editingFixture.hit(p.left, p.top + p.height / 2)?.offset, point)).toBe(
            point.offset
        );
    const point = points[4]!;
    await page.mouse.click(point.left, point.top + point.height / 2);
    expect((await state(page)).primary.selection.head).toBe(5);
    await page.evaluate(() => {
        const keys = window.editingFixture.keymap;
        keys.unbind("Backspace");
        keys.bind("F8", "delete-backward");
    });
    await page.keyboard.press("Backspace");
    expect((await state(page)).primary.selection.head).toBe(5);
    await page.keyboard.press("F8");
    expect(await page.evaluate(() => window.editingFixture.range(0, 17))).toBe("a\t界👩‍💻z\r\nsecond");
    await page.keyboard.press("Delete");
    expect(await page.evaluate(() => window.editingFixture.range(0, 12))).toBe("a\t界z\r\nsecond");
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowRight");
    expect((await state(page)).primary.selection.head).toBe(6); // CRLF moves as one grapheme.
    await page.keyboard.press("F8");
    expect(await page.evaluate(() => window.editingFixture.range(0, 10))).toBe("a\t界zsecond");
});

test("plain-text paste uses local line endings across a large backward selection", async ({ page }) => {
    await page.evaluate(() => {
        window.editingFixture.select("primary", { anchor: 230_000, head: 10_000 });
        window.editingFixture.focus("primary");
    });
    await page.getByRole("textbox", { name: "Primary source" }).evaluate((input) => {
        const event = new ClipboardEvent("paste", {
            clipboardData: new DataTransfer(),
            bubbles: true,
            cancelable: true
        });
        event.clipboardData!.setData("text/plain", "A\r\nB");
        if (event.clipboardData!.getData("text/plain") !== "A\r\nB")
            throw new Error("Synthetic clipboard fixture lost its data.");
        input.dispatchEvent(event);
    });
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(10_000, 10_003))).toBe("A\nB");
    expect(await state(page)).toMatchObject({
        document: { length: 20_003 },
        primary: { selection: { anchor: 10_003, head: 10_003 } }
    });
    await page.keyboard.press("ControlOrMeta+z");
    await ready(page);
    expect((await state(page)).document!.length).toBe(240_000);
});

test("pasting at mixed line endings respects each caret and the host's literal option", async ({ page }) => {
    for (const mode of ["local", "preserve"]) {
        if (mode === "preserve") await page.goto("/editing/?pasteLineEndings=preserve");
        await page.evaluate(() => {
            const f = window.editingFixture;
            f.setText("a\r\nb\nc");
            f.focus("primary");
            f.selections([
                { anchor: 0, head: 0 },
                { anchor: 3, head: 3 }
            ]);
        });
        await ready(page);
        await page.getByRole("textbox", { name: "Primary source", exact: true }).evaluate((input) => {
            const event = new ClipboardEvent("paste", {
                clipboardData: new DataTransfer(),
                bubbles: true,
                cancelable: true
            });
            event.clipboardData!.setData("text/plain", "1\r2\n3");
            input.dispatchEvent(event);
        });
        const text = await page.evaluate(() => {
            const f = window.editingFixture;
            return f.range(0, f.snapshot().document!.length);
        });
        expect(text).toBe(mode === "local" ? "1\r\n2\r\n3a\r\n1\n2\n3b\nc" : "1\r2\n3a\r\n1\r2\n3b\nc");
    }
});

test("the composing pane owns its pending edit and undo group across forwarded writes and history", async ({
    page
}) => {
    const events = await recordTypedText(page);
    await page.evaluate(() => {
        window.editingFixture.setText("alpha omega");
        window.editingFixture.select("primary", { anchor: 6, head: 11 });
        window.editingFixture.focus("primary");
    });
    await ready(page);
    const input = page.getByRole("textbox", { name: "Primary source" });
    const start = async () =>
        input.evaluate((node) => {
            const input = node as HTMLTextAreaElement;
            input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
            input.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: "ê" }));
            input.setRangeText("ê", input.selectionStart, input.selectionEnd, "end");
            input.dispatchEvent(
                new InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true })
            );
        });
    const end = (data = "ê") =>
        input.evaluate(
            (node, data) => node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data })),
            data
        );
    const before = (await state(page)).document!.revision;
    await start();
    const guarded = await page.evaluate(() => {
        const f = window.editingFixture,
            sibling = f.editors.secondary;
        const metadata = sibling.workspace.resource(sibling.view.documentId).metadata;
        const paste = sibling.captureInsertion();
        const hostWrite = f.edit([{ from: 0, to: 0, insert: "host " }]);
        paste?.cancel();
        const save = sibling.workspace.captureSave(sibling.view.documentId);
        return { captured: !!paste, hostWrite, save, stillPending: metadata.getSnapshot().inputPending };
    });
    const pending = { status: "refused", reason: "input-pending" };
    expect.soft(guarded).toEqual({ captured: false, hostWrite: pending, save: pending, stillPending: true });
    expect((await state(page)).document!.revision).toBe(before);
    expect(await events.jsonValue()).toHaveLength(0);
    await expect(page.locator("#primary .st-input-caret")).toHaveText("ê");
    await end("");
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(0, 7))).toBe("alpha ê");
    expect((await state(page)).document!.revision).toBe(before + 1);
    for (const operation of ["edit", "transact", "replaceText", "undo", "redo"] as const) {
        await page.evaluate(() => {
            const f = window.editingFixture;
            f.setText("alpha omega");
            f.edit([{ from: 0, to: 0, insert: "!" }]);
            f.history("undo");
            f.select("primary", { anchor: 6, head: 11 });
        });
        await start();
        const probe = await page.evaluate((operation) => {
            const { primary, secondary } = window.editingFixture.editors;
            const { workspace, view } = secondary,
                documentId = view.documentId;
            const options = { origin: "human" as const, expectedRevision: secondary.document().revision };
            const edits = [{ from: 0, to: 0, insert: "peer " }];
            const snapshot = () => ({
                text: primary.document().text(),
                selection: primary.view.getSnapshot().selection,
                history: workspace.observeHistory(documentId).getSnapshot()
            });
            const before = snapshot();
            const result =
                operation === "edit"
                    ? workspace.edit({ ...options, documentId, view, edits })
                    : operation === "transact"
                      ? workspace.transact(documentId, (tx) => tx.edit(edits), options)
                      : operation === "replaceText"
                        ? workspace.replaceText(documentId, "changed", { ...options, history: "reset" })
                        : workspace[operation]({ ...options, documentId });
            return { before, result, after: snapshot() };
        }, operation);
        expect.soft(probe.result, operation).toEqual(pending);
        expect.soft(probe.after, operation).toEqual(probe.before);
        await end();
        expect
            .soft(await page.evaluate(() => window.editingFixture.editors.primary.document().text()), operation)
            .toBe("alpha ê");
        await page.evaluate(() => window.editingFixture.history("undo"));
        expect
            .soft(await page.evaluate(() => window.editingFixture.editors.primary.document().text()), operation)
            .toBe("alpha omega");
        expect.soft((await state(page)).primary.selection, operation).toMatchObject({ anchor: 6, head: 11 });
    }
    await start();
    await page.evaluate(() => window.editingFixture.readOnly(true));
    const revision = (await state(page)).document!.revision;
    await end();
    expect((await state(page)).document!.revision).toBe(revision);
    expect((await state(page)).conflicts.at(-1)).toMatchObject({ reason: "read-only" });
    expect(await page.evaluate(() => window.editingFixture.conflictText())).toContain("ê");
    expect(await events.evaluate((list) => list.map((event) => event.text))).toEqual(Array(6).fill("ê"));
    expect((await state(page)).secondary.viewport.revision).toBe((await state(page)).document!.revision);
});

test("two views retain text and selections through persisted transitions, then dispose on final hide", async ({
    page
}, info) => {
    info.annotations.push({
        type: "page-transition-policy",
        description: "Synthetic persisted/final events; native back/forward-cache qualification remains external."
    });
    await page.evaluate(() => {
        window.editingFixture.setText("first\nsecond");
        window.editingFixture.select("secondary", { anchor: 6, head: 12 });
        window.editingFixture.focus("primary");
    });
    await ready(page);
    const before = await state(page),
        primary = page.getByRole("textbox", { name: "Primary source", exact: true });
    await primary.evaluate((node) => {
        node.dataset.retained = "yes";
    });
    for (let index = 0; index < 2; index++) {
        await page.evaluate(() => {
            window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
            window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        });
        const retained = await state(page);
        expect(retained.disposed).toBe(false);
        expect(retained.document).toEqual(before.document);
        expect(retained.primary.selection).toEqual(before.primary.selection);
        expect(retained.secondary.selection).toEqual(before.secondary.selection);
        await expect(primary).toHaveAttribute("data-retained", "yes");
    }
    await page.keyboard.type("!");
    await ready(page);
    expect((await state(page)).secondary.selection).toMatchObject({ anchor: 7, head: 13 });
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => window.editingFixture.range(0, 5))).toBe("!   f");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("textbox", { name: "Secondary source" })).toBeFocused();
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false })));
    expect((await state(page)).diagnostics).toMatchObject({ documents: 0, views: 0, subscriptions: 0, leases: 0 });
    expect((await state(page)).primary.viewport).toMatchObject({ disposed: true, pending: false });
    expect(await page.locator("textarea, .st-viewport").count()).toBe(0);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false })));
});

test("typed closers distinguish an automatically inserted delimiter at each caret", async ({ page }) => {
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.setText("\n)");
        f.selections([{ anchor: 0, head: 0 }]);
        f.focus("primary");
    });
    await page.keyboard.type("(");
    await page.evaluate(() =>
        window.editingFixture.selections([
            { anchor: 1, head: 1 },
            { anchor: 3, head: 3 }
        ])
    );
    await page.keyboard.type(")");
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(0, 5))).toBe("()\n))");
    await page.evaluate(() => window.editingFixture.selections([{ anchor: 1, head: 1 }]));
    await page.keyboard.type(")x");
    await expect(page.locator("#primary .st-viewport-row").first()).toHaveJSProperty("textContent", "()x)");
});

test("Backspace removes an automatic pair through a mapped edit and undo, but leaves a literal closer", async ({
    page
}) => {
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.setText("a");
        f.selections([{ anchor: 1, head: 1 }]);
        f.focus("primary");
    });
    await page.keyboard.type("(");
    await page.evaluate(() => window.editingFixture.edit([{ from: 0, to: 0, insert: "b" }]));
    const row = page.locator("#primary .st-viewport-row").first();
    await page.keyboard.press("Control+Backspace");
    await expect(row).toHaveJSProperty("textContent", "ba");
    await page.keyboard.press("Control+z");
    await expect(row).toHaveJSProperty("textContent", "ba()");
    await page.keyboard.press("Backspace");
    await expect(row).toHaveJSProperty("textContent", "ba");
    await page.keyboard.press("Control+z");
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.edit([{ from: 2, to: 3, insert: "[" }]);
        f.edit([{ from: 2, to: 3, insert: "(" }]);
        f.selections([{ anchor: 3, head: 3 }]);
    });
    await page.keyboard.press("Backspace");
    await page.keyboard.type("X");
    await expect(row).toHaveJSProperty("textContent", "baX)");
});

test("line indentation/outdent, CRLF Enter, paired brackets and vertical navigation use model selections", async ({
    page
}) => {
    const events = await recordTypedText(page);
    await page.evaluate(() => {
        window.editingFixture.setText("one\n\ttwo\nthree");
        window.editingFixture.select("primary", { anchor: 0, head: 9 });
        window.editingFixture.focus("primary");
    });
    await ready(page);
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => window.editingFixture.range(0, 22))).toBe("    one\n\t    two\nthree");
    await page.keyboard.press("Shift+Tab");
    expect(await page.evaluate(() => window.editingFixture.range(0, 14))).toBe("one\n\ttwo\nthree");
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("End");
    await page.keyboard.type("(");
    expect(await page.evaluate(() => window.editingFixture.range(14, 16))).toBe("()");
    await page.keyboard.type(")");
    expect((await state(page)).document!.length).toBe(16);
    expect((await state(page)).primary.selection.head).toBe(16);
    const pairRevision = (await state(page)).document!.revision;
    expect(
        await events.evaluate((list) => list.map(({ text, after }) => [text, after.revision, after.selection.head]))
    ).toEqual([
        ["(", pairRevision, 15],
        [")", pairRevision, 16]
    ]);
    await page.keyboard.press("ControlOrMeta+Home");
    await ready(page);
    await page.keyboard.press("ArrowDown");
    expect((await state(page)).primary.selection.head).toBe(4);
    await page.keyboard.press("ArrowUp");
    expect((await state(page)).primary.selection.head).toBe(0);
    await page.evaluate(() => {
        window.editingFixture.configure({ language: { tabSize: 4 } });
        window.editingFixture.setText("  \tone\r\nnext");
        window.editingFixture.select("primary", { anchor: 6, head: 6 });
        window.editingFixture.focus("primary");
    });
    await ready(page);
    await page.keyboard.press("Shift+Tab");
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(0, 9))).toBe("one\r\nnext");
    expect((await state(page)).primary.selection.head).toBe(3);
    await page.keyboard.press("Enter");
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(0, 11))).toBe("one\r\n\r\nnext");
    expect((await state(page)).primary.selection.head).toBe(5);
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(0, 12))).toBe("  \tone\r\nnext");
    expect((await state(page)).primary.selection.head).toBe(6);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(0, 11))).toBe("one\r\n\r\nnext");
    expect((await state(page)).primary.selection.head).toBe(5);
});

test("comment chords and shifted slash act on the captured lines", async ({ page }) => {
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.configure({ language: { tabSize: 2, lineComment: "//", blockComment: { open: "/*", close: "*/" } } });
        f.setText("  alpha\n// beta");
        f.focus("primary");
    });
    const input = page.getByRole("textbox", { name: "Primary source", exact: true });
    const rows = page.locator("#primary .st-viewport-row");
    const stroke = (key: string, shiftKey = false, code = "") =>
        input.evaluate(
            (node, args) =>
                !node.dispatchEvent(
                    new KeyboardEvent("keydown", { ...args, ctrlKey: true, bubbles: true, cancelable: true })
                ),
            { key, shiftKey, code }
        );
    await input.press("Control+a");
    await input.press("Control+k");
    expect(await stroke("c")).toBe(true);
    await expect(rows).toHaveText(["//   alpha", "// // beta"]);
    await input.press("Control+k");
    await input.press("Control+u");
    await expect(rows).toHaveText(["  alpha", "// beta"]);
    await input.press("Control+z");
    await expect(rows).toHaveText(["//   alpha", "// // beta"]);
    await input.press("Control+Shift+z");
    await expect(rows).toHaveText(["  alpha", "// beta"]);
    await page.evaluate(() => window.editingFixture.selections([{ anchor: 3, head: 5 }]));
    await input.press("Control+]");
    await expect(rows.first()).toHaveJSProperty("textContent", "    alpha");
    expect(await stroke(")", false, "Minus")).toBe(true);
    await expect(rows.first()).toHaveJSProperty("textContent", "  alpha");
    expect(await stroke("Dead", false, "BracketLeft")).toBe(true);
    await expect(rows.first()).toHaveJSProperty("textContent", "    alpha");
    await input.press("Control+[");
    await expect(rows.first()).toHaveJSProperty("textContent", "  alpha");
    expect(await stroke("/", true)).toBe(true);
    await expect(rows.first()).toHaveJSProperty("textContent", "  // alpha");
    expect(await stroke("/", true)).toBe(true);
    await input.press("Shift+Alt+a");
    await expect(rows.first()).toHaveJSProperty("textContent", "  a/* lp */ha");
    await input.press("Control+k");
    await page.evaluate(() => window.editingFixture.selections([{ anchor: 0, head: 0 }]));
    expect(await stroke("c")).toBe(false);
    await page.evaluate(() => window.editingFixture.configure({ language: {} }));
    for (const suffix of ["c", "u"]) {
        await input.press("Control+k");
        expect(await stroke(suffix)).toBe(true);
    }
    await expect(rows.first()).toHaveJSProperty("textContent", "  a/* lp */ha");
    await input.press("Control+k");
    await input.press("Escape");
    expect(await stroke("c")).toBe(false);
});

test("toggling a shared block comment places the next edit at the merged caret and undoes both", async ({ page }) => {
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.configure({ language: { blockComment: { open: "/*", close: "*/" } } });
        f.setText("a/**/b");
        f.selections([
            { anchor: 2, head: 2 },
            { anchor: 3, head: 3 }
        ]);
        f.focus("primary");
    });
    const input = page.locator("#primary textarea"),
        row = page.locator("#primary .st-viewport-row").first();
    await input.press("Shift+Alt+a");
    await expect(row).toHaveText("ab");
    await page.keyboard.type("X");
    await expect(row).toHaveText("aXb");
    await input.press("Control+z");
    await expect(row).toHaveText("ab");
    await input.press("Control+z");
    await expect(row).toHaveText("a/**/b");
    expect(await page.evaluate(() => window.editingFixture.selectionSet().ranges.map((r) => r.head))).toEqual([2, 3]);
});

test("Option Shift A toggles a block comment when the Apple layout produces an accented letter", async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "MacIntel" }));
    await page.reload();
    await ready(page);
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.configure({ language: { blockComment: { open: "/*", close: "*/" } } });
        f.setText("abc");
        f.selections([{ anchor: 0, head: 3 }]);
        f.focus("primary");
    });
    const input = page.locator("#primary textarea");
    await input.dispatchEvent("keydown", { key: "Å", code: "KeyA", altKey: true, shiftKey: true });
    await expect(page.locator("#primary .st-viewport-row").first()).toHaveText("/* abc */");
    await input.press("Meta+z");
    await expect(page.locator("#primary .st-viewport-row").first()).toHaveText("abc");
});

test("rebound history and Select All use the pane's document and leave native edits in host fields", async ({
    page
}) => {
    const input = page.locator("#primary textarea");
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.setText("two rows\nto select");
        f.focus("primary");
        f.keymap.unbind("Ctrl+a");
        f.keymap.unbind("Ctrl+z");
        f.keymap.bind("F8", "select-all");
        f.keymap.bind("F9", "undo");
    });
    const defaults = await input.evaluate((node) =>
        ["a", "z"].map((key) =>
            node.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true }))
        )
    );
    expect(defaults).toEqual([true, true]);
    await input.press("F8");
    await page.keyboard.type("X");
    await input.press("F9");
    expect(await page.evaluate(() => window.editingFixture.range(0, 18))).toBe("two rows\nto select");
    await page.evaluate(() => {
        const field = document.createElement("input");
        field.setAttribute("aria-label", "Host text");
        field.value = "host field";
        field.addEventListener("keydown", window.editingFixture.keymap.handle);
        document.body.append(field);
    });
    const field = page.getByRole("textbox", { name: "Host text" });
    await page.evaluate(() => window.editingFixture.keymap.bind("F10", "delete-word-forward"));
    await field.press("Home");
    await field.press("F10");
    await expect(field).toHaveValue("host field");
    await field.press("ArrowRight");
    await field.press("Backspace");
    await expect(field).toHaveValue("ost field");
    await field.press("Control+a");
    await page.keyboard.type("local");
    await field.press("F9");
    await expect(field).toHaveValue("local");
    const result = await page.evaluate(() => {
        const f = window.editingFixture;
        return { redo: f.command("redo"), again: f.command("redo"), text: f.range(0, 1) };
    });
    expect(result).toEqual({ redo: true, again: false, text: "X" });
});

test("a rebound chord belongs to its editor and leaves host field editing local", async ({ page }) => {
    const keys = await page.evaluate(() => {
        window.editingFixture.setText("abc");
        const { commands, keymap } = window.editingFixture;
        const host = document.createElement("div"),
            field = document.createElement("input");
        document.body.append(host);
        host.attachShadow({ mode: "open" }).append(field);
        field.focus();
        let calls = 0,
            enabled = true;
        const command = commands.register({
            id: "sample.action",
            label: "Sample action",
            enabled: () => enabled,
            run: () => {
                calls++;
            }
        });
        const keys = "Ctrl+k Ctrl+j";
        const old = keymap.bind(keys, "sample.action", { shared: true });
        const initial = keymap.getShortcuts("sample.action");
        keymap.unbind(keys);
        const unbound = keymap.getShortcuts("sample.action");
        keymap.bind(keys, "sample.action", { shared: true });
        old();
        keymap.bind(keys, "sample.action", { shared: true, priority: -1 });
        const rebound = keymap.getShortcuts("sample.action");
        const forward = (event: KeyboardEvent) => {
            keymap.handle(event);
        };
        field.addEventListener("keydown", forward);
        document.body.addEventListener("keydown", forward);
        const press = (key: string, isComposing = false, shiftKey = false) =>
            !field.dispatchEvent(
                new KeyboardEvent("keydown", {
                    key,
                    ctrlKey: true,
                    cancelable: true,
                    bubbles: true,
                    composed: true,
                    isComposing,
                    shiftKey
                })
            );
        try {
            const prefix = press("k"),
                chord = press("j");
            press("k");
            field.blur();
            field.focus();
            const afterBlur = press("j");
            press("k");
            window.editingFixture.selections([{ anchor: 1, head: 1 }]);
            const afterMove = press("j");
            const local = press("d"),
                composing = press("k", true);
            keymap.bind("Ctrl+k Ctrl+2", "sample.action", { shared: true });
            press("k");
            const shiftedDigit = press("2", false, true);
            enabled = false;
            const disabled = commands.run("sample.action");
            const listed = commands.list().find((entry) => entry.id === "sample.action");
            command();
            let retired = "";
            try {
                commands.run("sample.action");
            } catch (error) {
                retired = (error as Error).message;
            }
            return {
                prefix,
                chord,
                afterBlur,
                afterMove,
                local,
                composing,
                shiftedDigit,
                disabled,
                listed,
                retired,
                calls,
                initial,
                frozen: Object.isFrozen(initial),
                unbound,
                rebound,
                disposed: keymap.getShortcuts("sample.action")
            };
        } finally {
            command();
            document.body.removeEventListener("keydown", forward);
            host.remove();
        }
    });
    expect(keys).toEqual({
        prefix: true,
        chord: true,
        afterBlur: false,
        afterMove: false,
        local: false,
        composing: false,
        disabled: false,
        shiftedDigit: true,
        listed: { id: "sample.action", label: "Sample action", owner: "host", category: "General", enabled: false },
        retired: expect.stringContaining("Unknown command: sample.action"),
        calls: 2,
        initial: ["Ctrl+K Ctrl+J"],
        frozen: true,
        unbound: [],
        rebound: ["Ctrl+K Ctrl+J"],
        disposed: []
    });
});

test("popup bindings fall back in priority order and roll back conflicts without replacing the owner", async ({
    page
}) => {
    await page.goto("/editing/");
    expect(
        await page.evaluate(() => {
            const { commands, keymap } = window.editingFixture,
                calls: string[] = [];
            const press = (key: string) => keymap.handle(new KeyboardEvent("keydown", { key, cancelable: true }));
            const query = document.querySelector<HTMLTextAreaElement>(".st-find-query")!;
            const editor = document.querySelector("#primary textarea")!;
            let open = false;
            const higher = commands.register(
                {
                    id: "test.popup",
                    label: "Dismiss popup",
                    run: () => {
                        calls.push("popup");
                        return open;
                    }
                },
                { keys: ["Escape"], priority: 5, shared: true }
            );
            let conflict = false;
            try {
                commands.register(
                    {
                        id: "test.rejected",
                        label: "Duplicate",
                        run: () => {
                            calls.push("rejected");
                        }
                    },
                    { keys: ["F8", "Escape F8"], priority: 5, shared: true }
                );
            } catch {
                conflict = true;
            }
            const partial = commands.get("test.rejected") !== undefined || press("F8");
            commands.run("find.open");
            const fellBack = press("Escape") && document.activeElement === editor;
            open = true;
            commands.run("find.open");
            const dismissedPopup = press("Escape") && document.activeElement === query;
            higher();
            const dismissedFind = press("Escape") && document.activeElement === editor;
            return { calls, conflict, partial, fellBack, dismissedPopup, dismissedFind, after: press("Escape") };
        })
    ).toEqual({
        calls: ["popup", "popup"],
        conflict: true,
        partial: false,
        fellBack: true,
        dismissedPopup: true,
        dismissedFind: true,
        after: false
    });
});

test("Alt arrows move and copy lines while typing and Undo follow the selected block", async ({ page }) => {
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.setText("a\r\nb\nc");
        f.selections([{ anchor: 4, head: 3 }]);
        f.focus("primary");
    });
    const rows = page.locator("#primary .st-viewport-row");
    await page.keyboard.press("Alt+ArrowUp");
    await expect(rows).toHaveText(["b", "a", "c"]);
    await page.keyboard.press("Alt+Shift+ArrowDown");
    await page.keyboard.type("B");
    await expect(rows).toHaveText(["b", "B", "a", "c"]);
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await expect(rows).toHaveText(["a", "b", "c"]);
    expect((await state(page)).primary.selection).toMatchObject({ anchor: 4, head: 3 });
});

test("inserting lines above and below, deleting at EOF and Undo keep typing on the intended row", async ({ page }) => {
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.configure({ language: { enter: "keep" } });
        f.setText("  a\r\nend");
        f.selections([{ anchor: 6, head: 6 }]);
        f.focus("primary");
    });
    const rows = page.locator("#primary .st-viewport-row");
    await page.keyboard.press("Control+Shift+Enter");
    await expect(rows.nth(1)).toHaveJSProperty("textContent", "  ");
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Control+Enter");
    await page.keyboard.type("last");
    await expect(rows).toHaveText(["a", "", "end", "last"]);
    await expect(rows.nth(1)).toHaveJSProperty("textContent", "");
    await page.keyboard.press("Control+Shift+k");
    await page.keyboard.type("!");
    await expect(rows.last()).toHaveJSProperty("textContent", "end!");
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await expect(rows.last()).toHaveJSProperty("textContent", "last");
    await expect(page.getByRole("textbox", { name: "Primary source", exact: true })).toBeFocused();
});

test("typing a closing brace realigns the line and Undo restores its indentation", async ({ page }) => {
    await page.evaluate(() => {
        const f = window.editingFixture,
            text = "  if (ok) {\n      ";
        f.setText(text);
        f.selections([{ anchor: text.length, head: text.length }]);
        f.focus("primary");
    });
    await page.keyboard.type("}");
    const row = page.locator("#primary .st-viewport-row").nth(1);
    await expect(row).toHaveJSProperty("textContent", "  }");
    await page.keyboard.press("Control+z");
    await expect(row).toHaveJSProperty("textContent", "      ");
    await page.keyboard.type("x}");
    await expect(row).toHaveJSProperty("textContent", "      x}");
});

test("leaving an automatically indented blank line trims it with the next edit", async ({ page }) => {
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.configure({ language: { enter: "keep" } });
        f.setText("  a\r\nz");
        f.selections([{ anchor: 3, head: 3 }]);
        f.focus("primary");
    });
    const text = () =>
        page.evaluate(() => {
            const f = window.editingFixture;
            return f.range(0, f.snapshot().document!.length);
        });
    await page.keyboard.press("Enter");
    expect(await text()).toBe("  a\r\n  \r\nz");
    await page.keyboard.press("Control+End");
    expect(await text()).toBe("  a\r\n  \r\nz");
    await page.keyboard.type("!");
    expect(await text()).toBe("  a\r\n\r\nz!");
    await page.keyboard.press("Control+z");
    expect(await text()).toBe("  a\r\n  \r\nz");
    await page.evaluate(() => {
        const f = window.editingFixture;
        f.edit([{ from: 0, to: 0, insert: "#" }]);
        f.selections([{ anchor: 8, head: 8 }]);
    });
    await page.keyboard.press("Enter");
    expect(await text()).toBe("#  a\r\n\r\n  \r\nz");
    await page.keyboard.type(" ");
    await page.keyboard.press("Control+End");
    await page.keyboard.type("?");
    expect(await text()).toBe("#  a\r\n\r\n   \r\nz?");
    await expect(page.locator("#primary .st-viewport-row").last()).toHaveJSProperty("textContent", "z?");
});

test("very long graphemes delete whole", async ({ page }) => {
    await page.evaluate(() => {
        window.editingFixture.setText("x" + "\u0301".repeat(5000));
        window.editingFixture.select("primary", { anchor: 5001, head: 5001 });
        window.editingFixture.focus("primary");
    });
    await page.keyboard.press("Backspace");
    await expect.poll(async () => (await state(page)).document!.length).toBe(0);
    await page.keyboard.press("ControlOrMeta+z");
    expect((await state(page)).document!.length).toBe(5001);
});

test("indent commits before the next pointer action and undoes in one step", async ({ page }) => {
    const before = await page.evaluate(() => {
        const f = window.editingFixture;
        f.load("lines-10000");
        const doc = f.snapshot().document!;
        f.select("primary", { anchor: 0, head: doc.length });
        f.focus("primary");
        return { revision: doc.revision, length: doc.length, prefix: f.range(0, 24) };
    });
    const source = page.locator("#primary textarea");
    const row = page.locator("#primary .st-viewport-row").first();
    await source.evaluate((input) =>
        document.addEventListener(
            "keydown",
            () => {
                input.dataset.revisionAfterKey = String(window.editingFixture.snapshot().document!.revision);
            },
            { once: true }
        )
    );
    await source.press("Tab");
    await row.click({ position: { x: 50, y: 4 } });
    await expect(source).toHaveAttribute("data-revision-after-key", String(before.revision + 1));
    const after = await state(page);
    expect(after.document!.revision).toBe(before.revision + 1);
    expect(await page.evaluate(() => window.editingFixture.range(0, 28))).toBe("    " + before.prefix);
    await source.press("ControlOrMeta+z");
    expect((await state(page)).document!.length).toBe(before.length);
    expect(await page.evaluate(() => window.editingFixture.range(0, 24))).toBe(before.prefix);
});

test("a new language configuration applies only to subsequent commands", async ({ page }) => {
    const result = await page.evaluate(() => {
        const f = window.editingFixture;
        const text = "x\n".repeat(8192);
        f.setText(text);
        f.configure({ language: { tabSize: 2, lineComment: "//" } });
        f.select("primary", { anchor: 0, head: text.length });
        f.command("line-comment");
        const length = f.snapshot().document!.length;
        f.configure({ language: { tabSize: 4 } });
        f.select("primary", { anchor: 0, head: 0 });
        f.command("indent");
        return { length, prefix: f.range(0, 9), comment: f.editors.primary.settings().language.lineComment };
    });
    expect(result).toEqual({ length: 8192 * 5, prefix: "    // x\n", comment: "//" });
});

test("short shaped rows grow horizontal extent and a later revision discards obsolete measurements", async ({
    page
}) => {
    await page.evaluate(() => window.editingFixture.setText("界".repeat(512)));
    await ready(page);
    const large = (await state(page)).primary.viewport;
    expect(large.horizontalExtent).toBeGreaterThan(512 * large.columnWidth + 24);
    await page.evaluate(() => window.editingFixture.setText("x"));
    await ready(page);
    const small = (await state(page)).primary.viewport;
    expect(small.horizontalExtent).toBeLessThan(small.width);
    expect(small.physicalWidth).toBe(small.width);
});

test("a staged dead key occupies one cell and cancellation preserves the selected text", async ({
    page,
    browserName
}) => {
    test.skip(browserName !== "chromium", "This gesture uses the Chromium input protocol.");
    await page.evaluate(() => {
        window.editingFixture.setText("alpha omega");
        window.editingFixture.select("primary", { anchor: 6, head: 11 });
        window.editingFixture.focus("primary");
    });
    await ready(page);
    const cdp = await page.context().newCDPSession(page);
    const stage = () => cdp.send("Input.imeSetComposition", { text: "^", selectionStart: 1, selectionEnd: 1 });
    const revision = (await state(page)).document!.revision;
    await stage();
    expect(await state(page)).toMatchObject({ document: { revision }, primary: { input: "composing" } });
    const accent = page.locator("#primary .st-input-caret");
    await expect(accent).toBeVisible();
    await expect(accent).toHaveText("^");
    expect(
        await accent.evaluate((el) => {
            const start = window.editingFixture.coords(6)!,
                end = window.editingFixture.coords(7)!;
            const box = el.getBoundingClientRect();
            return Math.abs(box.left - start.left) < 1 && Math.abs(box.width - (end.left - start.left)) < 1;
        })
    ).toBe(true);
    await expect(page.locator("#primary textarea")).toHaveCSS("opacity", "0");
    await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(0, 11))).toBe("alpha omega");
    expect(await state(page)).toMatchObject({
        document: { revision },
        primary: { input: "idle", selection: { anchor: 6, head: 11 } }
    });
    await stage();
    await cdp.send("Input.insertText", { text: "ê" });
    await ready(page);
    expect(await page.evaluate(() => window.editingFixture.range(0, 7))).toBe("alpha ê");
    expect(await state(page)).toMatchObject({
        document: { revision: revision + 1 },
        primary: { input: "idle", selection: { head: 7 } }
    });
    await page.keyboard.press("ControlOrMeta+z");
    expect(await page.evaluate(() => window.editingFixture.range(0, 11))).toBe("alpha omega");
    await cdp.detach();
});

isolatedTest("native undo and redo belong to the focused text field", async ({ page }) => {
    const input = await mountShadowEditor(page, false),
        original = await shadowText(page);
    await input.focus();
    await page.keyboard.type("X");
    const edited = await shadowText(page);
    expect(edited).not.toBe(original);
    const field = page.getByRole("textbox", { name: "Search the document" });
    await page.evaluate(() => {
        const search = document.createElement("input");
        search.setAttribute("aria-label", "Search the document");
        document.body.append(search);
    });
    await field.fill("query");
    await field.press("Control+z");
    await expect(field).toHaveValue("");
    await field.press("Control+z");
    // Engines can deliver native history events to the last edited textarea after focus moves.
    const dispatchHistory = (inputType: string) =>
        input.evaluate((node, inputType) => {
            for (const type of ["beforeinput", "input"]) {
                node.dispatchEvent(
                    new InputEvent(type, { inputType, bubbles: true, cancelable: type === "beforeinput" })
                );
            }
        }, inputType);
    await dispatchHistory("historyUndo");
    expect(await shadowText(page)).toBe(edited);
    await input.focus();
    await page.keyboard.press("Control+z");
    expect(await shadowText(page)).toBe(original);
    await field.focus();
    await dispatchHistory("historyRedo");
    expect(await shadowText(page)).toBe(original);
    await input.focus();
    await page.keyboard.press("Control+Shift+z");
    expect(await shadowText(page)).toBe(edited);
});
