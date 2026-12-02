import { disabledLanguageFeatures } from "../helpers/language-options.ts";
import { mountShadowEditor } from "./shadow-editor.ts";
import { isolatedTest, expect } from "./fixtures.ts";
import { presentationTest as test } from "./presentation-fixture.ts";
import { paintedCharacter } from "../helpers/painted-character.ts";

test("a saved color action cannot open or displace a picker after editing and Undo", async ({ page }) => {
    const fixture = await page.evaluateHandle(async (disabled) => {
        const path = "/presentation-fixture/";
        const { Workspace } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        const { BrowserLspWorkspace, attachEditorLanguage, mountTextEditor, openWebSocketTransport } = (await import(
            path + "browser.js"
        )) as typeof import("../../src/browser/index.ts");
        const workspace = new Workspace();
        const file = workspace.createTextResource({
            title: "Colors",
            key: { scope: "test", resource: "colors", variant: "working" },
            text: '"#5fae99"',
            uri: "fixture:/colors",
            languageId: "generic"
        });
        const host = document.body.appendChild(document.createElement("main"));
        host.style.height = "220px";
        const editor = mountTextEditor(host, workspace, file.documentId, { ariaLabel: "Colors" });
        const provider = new BrowserLspWorkspace(workspace, {
            connect: (signal) => openWebSocketTransport("ws://" + location.host + "/lsp-fixture", { signal })
        });
        const { colors } = attachEditorLanguage(editor, provider, { ...disabled, colors: { control: true } });
        await provider.connect();
        async function discover() {
            const result = await colors.request();
            if (result.status !== "done" || !result.value.length) throw new Error("Expected a document color.");
            return result.value[0]!;
        }
        const choice = await discover();
        const mark = colors.colorAt(choice.from)!;
        return {
            retired: () => [colors.openPicker(mark), colors.openPicker(choice)],
            open: async () => colors.openPicker(await discover()),
            dispose() {
                editor.dispose();
                provider.dispose();
            }
        };
    }, disabledLanguageFeatures);
    const source = page.getByRole("textbox", { name: "Colors", exact: true });
    await source.press("End");
    await source.press("x");
    await source.press("ControlOrMeta+z");
    expect(await fixture.evaluate((api) => api.open())).toBe(true);
    const picker = page.getByRole("dialog", { name: "Color picker" });
    await expect(picker.getByRole("combobox", { name: "Format" })).toBeEnabled();
    expect(await fixture.evaluate((api) => api.retired())).toEqual([false, false]);
    await expect(picker.getByLabel("Color", { exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(source).toBeFocused();
    await fixture.evaluate((api) => api.dispose());
});

test("definition lookup uses its attached scope and recovers from a refused mount", async ({ page }) => {
    const fixture = await page.evaluateHandle(async (disabled) => {
        const path = "/presentation-fixture/";
        const { Workspace } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        const { BrowserLspWorkspace, attachEditorLanguage, mountTextEditor, openWebSocketTransport } = (await import(
            path + "browser.js"
        )) as typeof import("../../src/browser/index.ts");
        const workspace = new Workspace();
        const source = workspace.createTextResource({
            title: "Source",
            key: { scope: "test", resource: "source", variant: "working" },
            text: "const catalogue = 1;\ncatalogue",
            uri: "fixture:/source",
            languageId: "generic"
        });
        const host = document.createElement("main");
        host.style.height = "240px";
        document.body.append(host);
        const editor = mountTextEditor(host, workspace, source.documentId);
        const connect = (signal: AbortSignal) =>
            openWebSocketTransport("ws://" + location.host + "/lsp-fixture", { signal });
        const provider = new BrowserLspWorkspace(workspace, { maxScopes: 1, connect });
        const ownership = () => {
            const { leases, subscriptions } = workspace.metrics();
            return { leases, subscriptions };
        };
        const occupied = provider.createScope();
        const before = ownership();
        let refusal = "",
            retiredHits = 0,
            pointerHits = 0;
        try {
            attachEditorLanguage(editor, provider, {
                ...disabled,
                navigation: {
                    control: false,
                    linkAt() {
                        retiredHits++;
                        return undefined;
                    }
                }
            });
        } catch (error) {
            refusal = String(error);
        }
        const after = ownership();
        occupied.dispose();
        let cancelLookup = true;
        let prepared = 0;
        const language = attachEditorLanguage(editor, provider, {
            ...disabled,
            navigation: {
                control: false,
                linkAt() {
                    pointerHits++;
                    return undefined;
                }
            },
            documents() {
                if (cancelLookup) {
                    cancelLookup = false;
                    navigation.cancel();
                }
                return [workspace.document(source.documentId)];
            },
            prepare() {
                prepared++;
                return undefined;
            }
        });
        const sibling = attachEditorLanguage(editor, provider, { ...disabled, rename: { control: false } });
        sibling.dispose();
        sibling.dispose();
        const { navigation } = language;
        await provider.connect();
        return {
            ownership,
            pointerHits: () => pointerHits,
            before,
            after,
            refusal,
            retiredHits: () => retiredHits,
            cancelNext() {
                cancelLookup = true;
            },
            cancelled: () => !cancelLookup,
            prepared: () => prepared,
            lookup: async () => {
                const result = await navigation.request({ kind: "definition", offset: 23 });
                if (result.status === "done") return result.value.locationAt(0)?.from;
                return result.status === "failed" && result.error instanceof Error
                    ? result.error.message
                    : result.status;
            },
            finish() {
                language.dispose();
                provider.dispose();
                editor.dispose();
            }
        };
    }, disabledLanguageFeatures);
    expect(await fixture.evaluate((f) => f.refusal)).toContain("scope limit");
    expect(await fixture.evaluate((f) => f.after)).toEqual(await fixture.evaluate((f) => f.before));
    expect(await fixture.evaluate((f) => f.lookup())).toBe("stale");
    await fixture.evaluate((f) => f.cancelNext());
    const row = page.locator(".st-viewport-row").filter({ hasText: "const catalogue" });
    await expect(row).toBeVisible();
    const point = await paintedCharacter(row, "catalogue", 2);
    await page.keyboard.down("Control");
    await page.mouse.move(point.x, point.y);
    await expect.poll(() => fixture.evaluate((f) => f.pointerHits())).toBeGreaterThan(0);
    await expect.poll(() => fixture.evaluate((f) => f.cancelled())).toBe(true);
    expect(await fixture.evaluate((f) => f.prepared())).toBe(0);
    await page.keyboard.up("Control");
    expect(await fixture.evaluate((f) => f.retiredHits())).toBe(0);
    expect(await fixture.evaluate((f) => f.lookup())).toBe(6);
    await fixture.evaluate((f) => f.finish());
    expect(await fixture.evaluate((f) => f.ownership())).toEqual({ leases: 0, subscriptions: 0 });
});

test("location jumps stay in the issuing split and recheck a delayed cross-file open", async ({ page }) => {
    let target = "fixture:/local";
    await page.routeWebSocket("**/lsp-fixture", (client) => {
        const server = client.connectToServer();
        client.onMessage((message) => {
            const packet = JSON.parse(message.toString());
            if (packet.method !== "textDocument/definition") return server.send(message);
            const position = { line: target.endsWith("unopened") ? 1 : 0, character: 4 };
            client.send(
                JSON.stringify({
                    jsonrpc: "2.0",
                    id: packet.id,
                    result: [{ uri: target, range: { start: position, end: { ...position, character: 7 } } }]
                })
            );
        });
    });
    const fixture = await page.evaluateHandle(async (disabled) => {
        const path = "/presentation-fixture/";
        const { Workspace } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        const {
            BrowserLspWorkspace,
            attachEditorLanguage,
            createNavigationHistory,
            mountTextEditor,
            openWebSocketTransport
        } = (await import(path + "browser.js")) as typeof import("../../src/browser/index.ts");
        const workspace = new Workspace();
        function file(name: string) {
            return workspace.createTextResource({
                title: name,
                key: { scope: "jump", resource: name, variant: "working" },
                text: "let foo = 1",
                uri: "fixture:/" + name,
                languageId: "generic"
            });
        }
        const local = file("local"),
            other = file("other");
        function pane(id: Parameters<typeof mountTextEditor>[2]) {
            const host = document.body.appendChild(document.createElement("main"));
            host.style.height = "160px";
            return mountTextEditor(host, workspace, id);
        }
        const originView = workspace.createDocumentView(local.documentId);
        const sibling = pane(local.documentId),
            source = pane(originView),
            destination = pane(other.documentId);
        const provider = new BrowserLspWorkspace(workspace, {
            connect: (signal) => openWebSocketTransport("ws://" + location.host + "/lsp-fixture", { signal }),
            resolveTarget: async (uri) =>
                uri === "fixture:/unopened" ? { text: "short\nlet foo = 1", languageId: "generic" } : undefined
        });
        const history = createNavigationHistory(workspace);
        let release: (() => void) | undefined,
            calls = 0;
        type Open = "pending" | "replace" | "unavailable" | "wrong" | "detached" | "present" | "retire";
        let mode: Open = "pending",
            replacement: typeof source | undefined;
        const attachment = attachEditorLanguage(source, provider, {
            ...disabled,
            documents: () => [workspace.document(local.documentId), workspace.document(other.documentId)],
            navigation: {
                history,
                openDocument(target) {
                    calls++;
                    if (mode === "present" || mode === "retire") {
                        if (mode === "retire") source.dispose();
                        return "presented";
                    }
                    if (mode === "wrong") return sibling;
                    if (mode === "detached") {
                        destination.element.parentElement!.remove();
                        return destination;
                    }
                    if (mode === "unavailable") return undefined;
                    if (mode === "replace") {
                        replacement = pane(
                            workspace.createTextResource({
                                key: { scope: "jump", resource: "tab", variant: "working" },
                                title: "Tab",
                                text: "a much longer prefix\nnew text",
                                uri: target.document.uri,
                                languageId: "generic"
                            }).documentId
                        );
                        return replacement;
                    }
                    return new Promise<typeof source>((resolve) => {
                        release = () => resolve(destination);
                    });
                }
            }
        });
        await provider.connect();
        return {
            jump: async (open: Open = "pending") => {
                mode = open;
                await attachment.navigation.request({ kind: "definition" });
            },
            replacementCaret: () => replacement?.caret().offset,
            status: () => ({
                calls,
                back: history.getSnapshot().back,
                heads: [sibling, source, destination].map((editor) => editor.view.getSnapshot().selection.head)
            }),
            release: () => release?.(),
            cancel: attachment.navigation.cancel,
            back() {
                let mounted: typeof source | undefined;
                const outcome = history.back(undefined, (view) => (mounted = pane(view)));
                const offset = mounted?.caret().offset;
                mounted?.dispose();
                return { outcome, offset };
            },
            dispose() {
                source.dispose();
                sibling.dispose();
                destination.dispose();
                replacement?.dispose();
                provider.dispose();
                history.dispose();
                originView.dispose();
            }
        };
    }, disabledLanguageFeatures);
    try {
        await fixture.evaluate((f) => f.jump());
        expect(await fixture.evaluate((f) => f.status())).toEqual({ calls: 0, back: 1, heads: [0, 4, 0] });
        target = "fixture:/other";
        await fixture.evaluate((f) => f.jump());
        await fixture.evaluate((f) => {
            f.cancel();
            f.release();
        });
        expect(await fixture.evaluate((f) => f.status())).toEqual({ calls: 1, back: 1, heads: [0, 4, 0] });
        await fixture.evaluate((f) => f.jump());
        await fixture.evaluate((f) => f.release());
        await expect.poll(() => fixture.evaluate((f) => f.status())).toEqual({ calls: 2, back: 2, heads: [0, 4, 4] });
        target = "fixture:/unopened";
        await fixture.evaluate((f) => f.jump("replace"));
        expect.soft(await fixture.evaluate((f) => f.replacementCaret())).toBe("a much longer prefix\n".length + 4);
        target = "fixture:/other";
        await fixture.evaluate((f) => f.jump("present"));
        const notice = page.locator(".st-control-notice");
        expect.soft(await notice.allTextContents()).toEqual([]);
        await expect(page.locator(".st-navigation:visible")).toHaveCount(0);
        expect.soft(await fixture.evaluate((f) => f.status().back)).toBe(4);
        await fixture.evaluate((f) => f.jump("detached"));
        expect.soft(await notice.allTextContents()).toEqual(["The destination pane is unavailable."]);
        await fixture.evaluate((f) => f.jump("wrong"));
        await expect.soft(notice).toHaveText("The destination pane is unavailable.", { timeout: 800 });
        await fixture.evaluate((f) => f.jump("unavailable"));
        await expect(notice).toHaveText("The destination pane is unavailable.");
        await fixture.evaluate((f) => f.jump("retire"));
        expect.soft(await fixture.evaluate((f) => f.status().back)).toBe(5);
        expect(await fixture.evaluate((f) => f.back())).toEqual({
            outcome: { status: "done", value: undefined },
            offset: 4
        });
    } finally {
        await fixture.evaluate((f) => f.dispose());
    }
});

test("signature help can release focus to a host field and recover from a refused mount", async ({ page }) => {
    const fixture = await page.evaluateHandle(async (disabled) => {
        const path = "/presentation-fixture/";
        const { Workspace } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        const { BrowserLspWorkspace, attachEditorLanguage, mountTextEditor, openWebSocketTransport } = (await import(
            path + "browser.js"
        )) as typeof import("../../src/browser/index.ts");
        const workspace = new Workspace(),
            text = 'lookup("key", )';
        const source = workspace.createTextResource({
            title: "Source",
            key: { scope: "test", resource: "source", variant: "working" },
            text,
            uri: "fixture:/source",
            languageId: "generic"
        });
        const host = document.createElement("main"),
            field = document.createElement("input");
        host.style.height = "240px";
        field.setAttribute("aria-label", "Host field");
        document.body.append(host, field);
        const editor = mountTextEditor(host, workspace, source.documentId, { ariaLabel: "Source" });
        const caret = text.indexOf(")");
        editor.view.setSelection({ expectedRevision: 0, selection: { anchor: caret, head: caret } });
        editor.focus();
        const connect = (signal: AbortSignal) =>
            openWebSocketTransport("ws://" + location.host + "/lsp-fixture", { signal });
        const provider = new BrowserLspWorkspace(workspace, { connect, maxScopes: 1 });
        let allowOpen = false;
        const beforeOpen = () => allowOpen;
        const mount = () =>
            attachEditorLanguage(editor, provider, {
                ...disabled,
                signature: { control: false, beforeOpen },
                rename: { control: { beforeOpen } },
                hover: { control: false }
            });
        let tools = mount();
        const offline = [
            (await tools.signature.request()).status,
            (await tools.hover.request()).status,
            provider.getSnapshot().phase
        ];
        await provider.connect();
        const blocked = await tools.signature.request();
        const renameOpened = editor.commands.run("rename.start");
        allowOpen = true;
        tools.signature.subscribe(() => {
            if (tools.signature.getSnapshot().status === "ready") field.focus();
        });
        return {
            offline,
            blocked,
            renameOpened,
            status: () => tools.signature.getSnapshot().status,
            tryRetired() {
                tools.dispose();
                const retired = new BrowserLspWorkspace(workspace, { connect });
                retired.dispose();
                try {
                    attachEditorLanguage(editor, retired, { ...disabled, signature: { control: false } });
                } catch (error) {
                    return String(error);
                }
            },
            registered: () =>
                editor.commands
                    .list()
                    .filter((command) => command.id.startsWith("signature."))
                    .map((command) => command.id),
            remount() {
                tools = mount();
                editor.focus();
            },
            async requestAfterBlur() {
                const prior = tools.signature.request();
                field.focus();
                editor.focus();
                const next = await tools.signature.request();
                return [(await prior).status, next.status === "done" ? next.value.status : next.status];
            },
            hover() {
                tools.hover.request({ revision: editor.view.getSnapshot().revision, offset: 2 });
            },
            inspection() {
                return tools.hover.getSnapshot().status;
            },
            overload() {
                return tools.signature.getSnapshot().activeSignature;
            },
            binding() {
                const { scopes, documentParticipants } = provider.metrics();
                return [scopes, documentParticipants];
            },
            finish() {
                editor.dispose();
                provider.dispose();
            },
            owners() {
                const { views, subscriptions, leases } = workspace.metrics();
                return { views, subscriptions, leases };
            }
        };
    }, disabledLanguageFeatures);
    const source = page.getByRole("textbox", { name: "Source" }),
        field = page.getByRole("textbox", { name: "Host field" });
    expect(await fixture.evaluate((f) => [f.blocked, f.renameOpened])).toEqual([
        { status: "refused", reason: "view-unavailable" },
        false
    ]);
    expect(await fixture.evaluate((f) => f.offline)).toEqual(["refused", "refused", "disconnected"]);
    await source.press("Control+Shift+Space");
    await expect(field).toBeFocused();
    await page.keyboard.type("ok");
    await expect(field).toHaveValue("ok");
    expect(await fixture.evaluate((f) => f.status())).toBe("idle");
    expect(await fixture.evaluate((f) => f.tryRetired())).toContain("disposed");
    expect(await fixture.evaluate((f) => f.registered())).toEqual([]);
    await fixture.evaluate((f) => f.remount());
    await source.press("Control+Shift+Space");
    await expect.poll(() => fixture.evaluate((f) => f.status())).toBe("ready");
    expect(await fixture.evaluate((f) => f.requestAfterBlur())).toEqual(["stale", "ready"]);
    await source.pressSequentially("x");
    await expect.poll(() => fixture.evaluate((f) => f.status())).toBe("ready");
    await fixture.evaluate((f) => f.hover());
    await expect.poll(() => fixture.evaluate((f) => f.inspection())).toBe("ready");
    const overload = await fixture.evaluate((f) => f.overload());
    await source.press("ArrowDown");
    expect(await fixture.evaluate((f) => f.overload())).not.toBe(overload);
    await source.press("Escape");
    expect(await fixture.evaluate((f) => f.inspection())).toBe("ready");
    expect(await fixture.evaluate((f) => f.binding())).toEqual([1, 1]);
    await fixture.evaluate((f) => f.finish());
    expect(await fixture.evaluate((f) => f.owners())).toEqual({ views: 0, subscriptions: 0, leases: 0 });
});

isolatedTest("a read-only pane can inspect links and refuses completion on the shared connection", async ({ page }) => {
    await mountShadowEditor(page, true);
    const result = await page.evaluate(async (disabled) => {
        const path = "/shadow-focus/browser.js";
        const { mountTextEditor, attachEditorLanguage } = (await import(
            path
        )) as typeof import("../../src/browser/index.ts");
        const { workspace, source, editor, provider, dispose } = window.shadowFocus;
        await provider!.connect();
        const epoch = provider!.getSnapshot().epoch;
        const host = document.createElement("div");
        document.body.append(host);
        const second = mountTextEditor(host, workspace, source.documentId, { readOnly: true });
        try {
            const language = attachEditorLanguage(second, provider!, {
                ...disabled,
                links: { paint: false },
                completion: { control: true },
                codeActions: { control: true },
                serverCommands: {}
            });
            const { links, completion, codeActions, serverCommands: commands } = language;
            editor.dispose();
            await links.request();
            const result = {
                status: links.getSnapshot().status,
                sameConnection: provider!.getSnapshot().epoch === epoch,
                offered: second.commands.get("completion.request")?.enabled,
                completion: await completion.request(),
                fixesOffered: second.commands.get("code-actions.show")?.enabled,
                fixes: await codeActions.request(),
                command: await commands.run("edit")
            };
            language.dispose();
            return result;
        } finally {
            second.dispose();
            host.remove();
            await dispose();
        }
    }, disabledLanguageFeatures);
    expect(result).toEqual({
        status: "ready",
        sameConnection: true,
        offered: false,
        completion: { status: "refused", reason: "read-only" },
        fixesOffered: false,
        fixes: { status: "refused", reason: "read-only" },
        command: { status: "refused", reason: "read-only" }
    });
});
