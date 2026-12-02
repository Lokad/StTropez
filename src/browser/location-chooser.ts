import { resultPosition } from "./find-status.ts";
import { asError } from "../protocol/wire.ts";
import { formatLocation, locationExcerpt } from "./location-excerpt.ts";
import { showControlNotice } from "./control-notice.ts";
import { lostOverlayAnchor, mountAnchoredOverlay } from "./anchored-overlay.ts";
import { builtinKeyPriority } from "./command-registry.ts";
import { choiceRows, moveChoice } from "./choice-rows.ts";
import { editorElement } from "./editor-element.ts";
import { isMountedEditor } from "./captured-view.ts";
import { viewUnavailable, failed, refused, stale } from "../core/outcome.ts";
import type {
    NavigationController,
    NavigationControllerOptions,
    NavigationKind,
    NavigationPresentation,
    NavigationResult
} from "./navigation-controller.ts";
import type { NavigationOrigin } from "./navigation-history.ts";
import type { TextEditor } from "./text-editor.ts";

export function mountLocationChooser(
    editor: TextEditor,
    navigation: NavigationController,
    options: NavigationControllerOptions,
    refusal: (kind: NavigationKind) => ReturnType<typeof refused<"unsupported" | "disconnected">> | undefined
) {
    const notice = (error: unknown) => showControlNotice(editor, asError(error).message);
    const doc = editor.element.ownerDocument;
    const panel = editorElement(doc, "section", "navigation");
    panel.setAttribute("aria-label", "Symbol locations");
    const status = editorElement(doc, "div", "navigation-count");
    panel.append(status);
    const rows = choiceRows(panel, 50, "navigation-choices");
    const overlay = mountAnchoredOverlay(editor, panel, {
        transient: true,
        dismissOn: ["focus-leave", "outside-pointerdown"],
        onHide(reason, focused) {
            if (focused && lostOverlayAnchor(reason)) editor.focus();
            if (
                reason === "focus-leave" ||
                reason === "expired" ||
                reason === "superseded" ||
                reason === "outside-pointerdown"
            )
                cancel();
        }
    });
    type Search = { origin: NavigationOrigin | undefined; result?: NavigationResult; index: number };
    let active: Search | undefined;
    let disposed = false;
    function hide() {
        active = undefined;
        rows.set(0, 0);
        overlay.hide();
    }
    function cancel() {
        hide();
        navigation.cancel();
    }
    function choose(search: Search, index: number) {
        const choice = search.result?.locationAt(index);
        return (
            active === search &&
            !!choice?.open((target) => {
                hide();
                const finish = () => {
                    if (navigation.getSnapshot().result === search.result) navigation.cancel();
                };
                const visit = (open: () => boolean) => (search.origin ? search.origin.visit(open) : open());
                const place = (pane: NavigationPresentation) => {
                    if (pane === "presented") return true;
                    if (
                        pane &&
                        isMountedEditor(pane, editor.workspace) &&
                        !pane.getSnapshot().disabled &&
                        pane.document().language?.uri === target.document.uri
                    ) {
                        const point =
                            pane.view.documentId === target.document.documentId
                                ? { ...target, to: target.from }
                                : target.document.buffer.positionAt(target.from);
                        if (
                            pane.reveal(point, { select: true, focus: true, align: "center-if-outside" }).status ===
                            "done"
                        )
                            return true;
                    }
                    const reporter = editor.signal.aborted && pane?.workspace === editor.workspace ? pane : editor;
                    showControlNotice(reporter, "The destination pane is unavailable.");
                    return false;
                };
                let pending = false;
                try {
                    visit(() => {
                        const pane =
                            editor.view.documentId === target.document.documentId
                                ? editor
                                : options.openDocument?.(target);
                        if (!pane || pane === "presented" || !("then" in pane)) return place(pane);
                        pending = true;
                        void pane
                            .then((destination) => choice.open(() => visit(() => place(destination))))
                            .catch((error) => {
                                if (!disposed && navigation.getSnapshot().result === search.result) notice(error);
                            })
                            .finally(finish);
                        return false;
                    });
                } catch (error) {
                    notice(error);
                } finally {
                    if (!pending) finish();
                }
            })
        );
    }
    function render(search: Search) {
        const result = search.result!;
        status.textContent = resultPosition(search.index + 1, result.count);
        rows.set(result.count, search.index, (index, button) => {
            const target = result.locationAt(index)!;
            const excerpt = locationExcerpt(target);
            const { documentId, uri } = target.document;
            const title = editor.workspace.document(documentId).title;
            const file =
                title && title !== uri ? title : (uri.split(/[?#]/, 1)[0]!.split(/[/:]/).filter(Boolean).at(-1) ?? uri);
            button.textContent = formatLocation(file, excerpt.line, excerpt.column);
            button.dataset.location = String(index);
            const code = doc.createElement("code"),
                mark = doc.createElement("mark");
            mark.textContent = excerpt.match;
            code.append(excerpt.before, mark, excerpt.after);
            button.append(code);
            button.onclick = () => choose(search, index);
        });
    }
    const request: NavigationController["request"] = async ({
        kind = "definition",
        offset: pointed,
        includeDeclaration = true
    } = {}) => {
        const reason = refusal(kind);
        if (reason) return reason;
        if (disposed) return stale;
        const { selection, revision } = editor.view.getSnapshot();
        const offset = pointed ?? selection.head;
        let origin: NavigationOrigin | undefined;
        try {
            const link = kind === "definition" && options.linkAt?.(offset);
            if (link) {
                cancel();
                link.open();
                return stale;
            }
            origin = options.history?.capture(editor, offset);
        } catch (error) {
            cancel();
            return failed(error);
        }
        if (disposed) return stale;
        if (options.history && !origin) {
            cancel();
            return viewUnavailable;
        }
        const search: Search = { origin, index: 0 };
        active = search;
        rows.set(0, 0);
        editor.focus();
        if (pointed === undefined)
            editor.viewport.revealOffset(offset, {
                affinity: selection.headAffinity ?? "after",
                vertical: "center-if-outside",
                horizontal: "nearest"
            });
        status.textContent = kind === "definition" ? "Finding definition…" : "Finding references…";
        overlay.show({ revision, offset });
        const outcome = await navigation.request({ kind, offset, includeDeclaration });
        if (active === search) {
            if (outcome.status === "failed") {
                hide();
                notice(outcome.error);
            } else if (outcome.status !== "done") hide();
            else {
                search.result = outcome.value;
                if (outcome.value.count === 1) choose(search, 0);
                else if (outcome.value.count) render(search);
                else {
                    hide();
                    notice(kind === "definition" ? "No definition found." : "No references found.");
                }
            }
        }
        return outcome;
    };
    const stops: (() => void)[] = [
        navigation.subscribe((after) => {
            const state = navigation.getSnapshot();
            if (active && (state.status === "expired" || state.status === "idle")) {
                const search = active;
                after(() => {
                    if (search === active) hide();
                });
            }
        })
    ];
    const register = (
        id: string,
        label: string,
        key: string,
        run: () => void,
        enabled = () => !!active?.result?.count && !panel.hidden
    ) => {
        stops.push(
            editor.commands.register(
                { id: "navigation." + id, label, owner: "editor", enabled, run },
                {
                    keys: [key],
                    priority: builtinKeyPriority.completion,
                    shared: true,
                    repeat: key.startsWith("Arrow") || key.startsWith("Page")
                }
            )
        );
    };
    const blur = () => {
        if (active) cancel();
    };
    doc.defaultView!.addEventListener("blur", blur);
    function dispose() {
        disposed = true;
        doc.defaultView!.removeEventListener("blur", blur);
        for (const stop of stops.splice(0)) stop();
        active = undefined;
        rows.dispose();
        overlay.dispose();
    }
    try {
        register(
            "definition",
            "Go to definition",
            "F12",
            () => {
                void request({ kind: "definition" });
            },
            () => !disposed && !refusal("definition")
        );
        register(
            "references",
            "Find references",
            "Shift+F12",
            () => {
                void request({ kind: "references" });
            },
            () => !disposed && !refusal("references")
        );
        for (const [id, label, key, direction, page] of [
            ["previous", "Previous location", "ArrowUp", -1, false],
            ["next", "Next location", "ArrowDown", 1, false],
            ["page-up", "Previous locations page", "PageUp", -1, true],
            ["page-down", "Next locations page", "PageDown", 1, true]
        ] as const)
            register(id, label, key, () => {
                const search = active;
                if (!search?.result?.count) return;
                const focused = panel.querySelector<HTMLButtonElement>("button:focus");
                const index = focused ? Number(focused.dataset.location) : search.index;
                editor.focus();
                if (active !== search) return;
                search.index = moveChoice(
                    index,
                    search.result.count,
                    direction,
                    page ? Math.max(1, rows.pageSize()) : undefined
                );
                render(search);
            });
        register("open", "Open location", "Enter", () => {
            if (active) choose(active, active.index);
        });
        register(
            "dismiss",
            "Close locations",
            "Escape",
            () => {
                cancel();
                editor.focus();
            },
            () => !!active && !panel.hidden
        );
    } catch (error) {
        dispose();
        throw error;
    }
    panel.onpointerdown = (event) => event.preventDefault();
    panel.onkeydown = (event) => {
        if (event.key === "Enter" && (event.target as HTMLElement).closest("button")) return;
        editor.keymap.handle(event);
    };
    return { request, cancel, dispose };
}
