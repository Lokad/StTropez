import { test, expect } from "./fixtures.ts";
import { viewportModules } from "../helpers/fixture-modules.ts";

test("viewport input ownership and render delivery survive removal, reentrancy and disposal", async ({ page }) => {
    await viewportModules(page, "/viewport-input/");
    await page.goto("/viewport/");
    const result = await page.evaluate(async () => {
        const path = "/viewport-input/";
        const { Workspace } = (await import(path + "core.js")) as typeof import("../../src/index.ts");
        const { mountViewport } = (await import(
            path + "viewport.js"
        )) as typeof import("../../src/browser/viewport.ts");
        const workspace = new Workspace(),
            source = workspace.createTextResource({
                title: "Input",
                key: { scope: "test", resource: "interaction", variant: "text" },
                text: "a\nb\nc\nd\n"
            });
        const host = document.createElement("section");
        host.style.cssText = "height:220px;width:800px;position:fixed;top:0;left:0";
        document.body.append(host);
        const view = workspace.createDocumentView(source.documentId);
        const { viewport, bindInput } = mountViewport(host, workspace, source.documentId, { view });
        const root = viewport.element,
            input = document.createElement("textarea");
        root.append(input);
        const order: string[] = [];
        let stopLater = () => {},
            focus = 0,
            errors = 0,
            afterError = 0;
        const stopFirst = viewport.onRender(() => {
            order.push("first");
            stopFirst();
            stopRemoved();
            stopLater = viewport.onRender(() => order.push("later"));
            workspace.edit({
                documentId: source.documentId,
                expectedRevision: 0,
                edits: [{ from: 0, to: 0, insert: "x" }],
                origin: "host"
            });
        });
        const stopRemoved = viewport.onRender(() => order.push("removed")),
            stopLast = viewport.onRender(() => order.push("last"));
        const error = (event: ErrorEvent) => {
            if (event.error?.message === "viewport observer test") {
                errors++;
                event.preventDefault();
            }
        };
        window.addEventListener("error", error);
        try {
            viewport.flush();
            const firstOrder = [...order];
            viewport.flush();
            const secondOrder = [...order];
            stopLast();
            stopLater();
            const stopError = viewport.onRender(() => {
                stopError();
                throw new Error("viewport observer test");
            });
            const stopAfter = viewport.onRender(() => afterError++);
            viewport.invalidate();
            viewport.flush();
            stopAfter();
            const binding = bindInput(() => {
                focus++;
                input.focus({ preventScroll: true });
            });
            let duplicate = false;
            try {
                bindInput(() => {});
            } catch {
                duplicate = true;
            }
            const buffer = workspace.document(source.documentId).buffer,
                folding = viewport.view.folding;
            const ranges = [
                { id: "first", from: 0, to: buffer.offsetAt(2) },
                { id: "second", from: buffer.offsetAt(2), to: buffer.offsetAt(4) }
            ];
            folding.setRanges(folding.getSnapshot(), ranges.slice(0, 1));
            viewport.flush();
            binding.setComposing(true);
            root.classList.remove("st-composing");
            const button = root.querySelector<HTMLButtonElement>(".st-fold-button")!;
            button.disabled = false;
            button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            const guarded = !folding.getSnapshot().regions[0]!.collapsed;
            binding.setComposing(false);
            const existingEscaped = button.tabIndex === -1;
            folding.setRanges(folding.getSnapshot(), ranges);
            viewport.flush();
            const newEscaped = [...root.querySelectorAll<HTMLButtonElement>(".st-fold-button")].every(
                (button) => button.tabIndex === -1
            );
            root.setAttribute("data-st-tab-escape", "");
            viewport.invalidate();
            viewport.flush();
            const markersIgnored = [...root.querySelectorAll<HTMLButtonElement>(".st-fold-button")].every(
                (button) => button.tabIndex === -1
            );
            button.focus();
            button.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
            const escapedFocus = document.activeElement === input && focus === 1;
            button.focus();
            folding.setRanges(folding.getSnapshot(), []);
            viewport.flush();
            const removedFocus = document.activeElement === input && focus === 2;
            binding.dispose();
            const replacement = bindInput(() => viewport.dispose());
            replacement.setComposing(true);
            binding.dispose();
            const expired = !binding.setComposing(false) && root.classList.contains("st-composing");
            replacement.setComposing(false);
            folding.setRanges(folding.getSnapshot(), ranges.slice(0, 1));
            viewport.flush();
            root.querySelector<HTMLButtonElement>(".st-fold-button")!.focus();
            let afterDestroy = 0;
            viewport.onRender(() => afterDestroy++);
            folding.setRanges(folding.getSnapshot(), []);
            viewport.flush();
            const destroyed = viewport.metrics();
            const inactive = !replacement.setComposing(true);
            replacement.dispose();
            let closedRender = "";
            try {
                viewport.onRender(() => afterDestroy++);
            } catch (error) {
                closedRender = (error as Error).message;
            }
            viewport.flush();
            return {
                firstOrder,
                secondOrder,
                revision: workspace.document(source.documentId).revision,
                errors,
                afterError,
                duplicate,
                guarded,
                existingEscaped,
                newEscaped,
                markersIgnored,
                escapedFocus,
                removedFocus,
                expired,
                inactive,
                afterDestroy,
                closedRender,
                destroyed: {
                    disposed: destroyed.disposed,
                    revision: destroyed.revision,
                    rows: destroyed.rows,
                    pending: destroyed.pending
                }
            };
        } finally {
            window.removeEventListener("error", error);
            viewport.dispose();
            view.dispose();
            workspace.release(source.documentId, { discard: true });
            host.remove();
        }
    });
    expect(result).toEqual({
        firstOrder: ["first", "last"],
        secondOrder: ["first", "last", "last", "later"],
        revision: 1,
        errors: 1,
        afterError: 1,
        duplicate: true,
        guarded: true,
        existingEscaped: true,
        newEscaped: true,
        markersIgnored: true,
        escapedFocus: true,
        removedFocus: true,
        expired: true,
        inactive: true,
        afterDestroy: 0,
        closedRender: "Viewport is disposed.",
        destroyed: { disposed: true, revision: null, rows: 0, pending: false }
    });
});
