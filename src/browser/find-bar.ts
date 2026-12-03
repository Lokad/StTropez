import { findStatus } from "./find-status.ts";
import { throwDisposed } from "../core/bounds.ts";
import type { TextComparison } from "./comparison.ts";
import { identifierAt } from "../core/identifier.ts";
import { onAbort } from "./listen.ts";
import { controlButton, editorElement } from "./editor-element.ts";
import { cssZoom } from "./dom-coordinates.ts";
import { NotificationScope, Store, type Observable } from "../core/observable.ts";
import type { TextEditor } from "./text-editor.ts";
import { createFindController, type FindController, type FindMetrics, type FindSnapshot } from "./find.ts";
import { createRegexFindBackend } from "./regex-find.ts";
import { bindFindCommands } from "./find-controls.ts";

export interface FindBarOptions {
    /** Choose an in-flow bar or an overlay above the editor. */
    readonly placement?: "docked" | "overlay";
    /** Supply the worker used for regular-expression search. */
    readonly createWorker?: () => Worker;
    /** Supply display text identifying the current search target. */
    readonly targetLabel?: (editor: TextEditor) => string;
}
export interface FindBar extends Observable<FindSnapshot | null> {
    /** Root element owned by this mount. */
    readonly element: HTMLElement;
    /** Read timing measurements for the active search target when available. */
    readonly metrics: () => FindMetrics | null;
    /** Register the editor or comparison as a search target until detached. */
    readonly attach: (target: TextEditor | TextComparison) => () => void;
    /** Make the supplied editor the active Find target. */
    readonly setTarget: (editor: TextEditor) => void;
    /** Open Find and optionally show the replacement field. */
    readonly open: (options?: Readonly<{ replace?: boolean }>) => void;
    /** Close the bar and return focus to the active editor. */
    readonly close: () => void;
    readonly dispose: () => void;
}

function selectedFindQuery(source: TextEditor, regex: boolean): string | undefined {
    const { anchor, head } = source.view.getSnapshot().selection;
    const limit = 4096;
    if (Math.abs(head - anchor) > limit) return;
    const buffer = source.document().buffer;
    const text =
        anchor === head
            ? identifierAt(buffer, head, limit)
            : buffer.slice(Math.min(anchor, head), Math.max(anchor, head));
    if (!text || /[\r\n]/.test(text)) return;
    const query = regex ? text.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&") : text;
    return query.length <= limit ? query : undefined;
}

/** Mount outside the editor subtree. One bar can follow several independently mounted panes. */
export function mountFindBar(host: HTMLElement, options: FindBarOptions = {}): FindBar {
    const doc = host.ownerDocument;
    function node<K extends keyof HTMLElementTagNameMap>(tag: K, part: string, parent: HTMLElement) {
        const child = editorElement(doc, tag, part);
        parent.append(child);
        return child;
    }
    const bar = node("section", "find-bar", host);
    bar.dataset.placement = options.placement ?? "docked";
    bar.hidden = true;
    bar.setAttribute("aria-label", "Find and replace");
    function field(parent: HTMLElement, part: string, label: string, placeholder: string) {
        const input = node("textarea", part, parent);
        input.setAttribute("aria-label", label);
        input.title = "Ctrl/Cmd+Enter inserts a line break";
        input.placeholder = placeholder;
        input.wrap = "off";
        input.spellcheck = false;
        input.rows = 1;
        input.oninput = () => {
            input.rows = input.value.includes("\n") ? 2 : 1;
        };
        return input;
    }
    function button(parent: HTMLElement, part: string, caption: string, action: () => void, label = caption) {
        const control = controlButton(parent, caption, action);
        control.className = "st-" + part;
        control.title = label;
        control.ariaLabel = control.title;
        return control;
    }
    const expand = button(bar, "replace-toggle", "Replace…", () => {
        showReplacement(!!row.hidden);
        (row.hidden ? query : replacement).focus({ preventScroll: true });
    });
    const query = field(bar, "find-query", "Find text", "Find in this file");
    const row = node("span", "replace-controls", bar);
    const replacement = field(row, "replacement", "Replacement text", "Replace with");
    const replace = button(row, "replace-current", "Replace", () => {
        replacement.focus({ preventScroll: true });
        target?.commands.run("find.replace-current", "button");
    });
    const all = button(row, "replace-all", "Replace all", () => target?.commands.run("find.replace-all", "button"));
    const flags = node("span", "find-options", bar);
    flags.setAttribute("role", "group");
    flags.setAttribute("aria-label", "Search options");
    function toggle(part: string, caption: string, label: string) {
        const el = button(
            flags,
            part,
            caption,
            () => {
                el.setAttribute("aria-pressed", String(!pressed(el)));
                query.focus();
                find?.setFlags(searchFlags());
            },
            label
        );
        el.setAttribute("aria-pressed", "false");
        return el;
    }
    const matchCase = toggle("find-case", "Aa", "Match case");
    const wholeWord = toggle("find-word", "Word", "Match whole word");
    const regex = toggle("find-regex", ".*", "Use regular expression");
    const selection = button(flags, "find-selection", "In selection", toggleSelection);
    function toggleSelection() {
        find?.setInSelection(!find.getSnapshot().inSelection);
    }
    regex.disabled = !options.createWorker;
    const pressed = (control: HTMLButtonElement) => control.getAttribute("aria-pressed") === "true";
    function searchFlags() {
        return { regularExpression: pressed(regex), wholeWord: pressed(wholeWord), matchCase: pressed(matchCase) };
    }
    const previous = button(bar, "find-previous", "↑", () => target?.commands.run("find.previous"), "Previous match");
    const next = button(bar, "find-next", "↓", () => target?.commands.run("find.next"), "Next match");
    button(bar, "find-close", "Close", close).title = "Close find (Escape)";
    const name = node("span", "find-target", bar);
    const status = node("output", "find-status", bar);
    function value() {
        return pressed(regex)
            ? replacement.value.replace(/\\([\\n])/g, (_, ch) => (ch === "n" ? "\n" : "\\"))
            : replacement.value;
    }
    function showReplacement(show: boolean) {
        row.hidden = !show;
        expand.setAttribute("aria-expanded", String(show));
    }
    showReplacement(false);
    const scope = new NotificationScope();
    const store = new Store<FindSnapshot | null>(null, scope);
    const panes = new Map<TextEditor, () => void>();
    let target: TextEditor | undefined;
    let find: FindController | undefined;
    let unsubscribe: (() => void) | undefined;
    let cached: FindSnapshot | undefined;
    let disposed = false;
    function inset(editor: TextEditor, pixels: number) {
        const root = editor.element;
        root.classList.toggle("st-find-inset", pixels > 0);
        if (!pixels) root.style.removeProperty("--st-find-inset");
        else if (root.style.getPropertyValue("--st-find-inset") !== pixels + "px")
            root.style.setProperty("--st-find-inset", pixels + "px");
    }
    function placeOverlay() {
        if (!overlaySize) return;
        const parent = bar.offsetParent;
        if (!target || bar.hidden || !(parent instanceof HTMLElement)) {
            for (const pane of panes.keys()) inset(pane, 0);
            return;
        }
        const viewport = target.element.getBoundingClientRect();
        // Review controls and pane headings stay above the bar.
        const comparison = target.element.closest(".st-comparison");
        const top = comparison
            ? (viewport.top - parent.getBoundingClientRect().top) / cssZoom(parent) -
              parent.clientTop +
              parent.scrollTop
            : 0;
        bar.style.top = Math.max(0, top) + "px";
        const box = bar.getBoundingClientRect();
        for (const pane of panes.keys()) {
            const rect = pane.element.getBoundingClientRect();
            const sameReview = comparison?.contains(pane.element);
            const overlap = (sameReview || (box.left < rect.right && box.right > rect.left)) && box.top < rect.bottom;
            inset(pane, overlap ? Math.max(0, Math.ceil((box.bottom - rect.top) / cssZoom(pane.element))) : 0);
        }
    }
    let placementFrame: number | undefined;
    const win = doc.defaultView!;
    const overlaySize =
        options.placement === "overlay"
            ? new ResizeObserver(() => {
                  if (placementFrame === undefined)
                      placementFrame = win.requestAnimationFrame(() => {
                          placementFrame = undefined;
                          placeOverlay();
                      });
              })
            : undefined;
    overlaySize?.observe(bar);
    function release() {
        cached = undefined;
        find?.dispose();
        unsubscribe?.();
        unsubscribe = undefined;
        find = undefined;
        scope.publish(store, null);
    }
    function render() {
        const state = find?.getSnapshot();
        selection.setAttribute("aria-pressed", String(!!state?.inSelection));
        const readOnly = target?.getSnapshot().readOnly ?? false;
        const label = target && (options.targetLabel?.(target) ?? target.document().title);
        name.textContent = readOnly ? label + " · " + "read-only" : "";
        const message = state ? findStatus(state) : "";
        status.textContent = message;
        const ready = state?.status === "ready";
        const searching = state?.status === "searching";
        const matches = !!state?.count;
        status.classList.toggle("no-matches", ready && !matches && !!state.query);
        status.classList.toggle("search-failed", state?.status === "failed");
        query.ariaInvalid = String(state?.reason === "invalid-pattern");
        previous.disabled = next.disabled = !(searching || (ready && matches));
        replace.disabled = readOnly || !matches || !(ready || (searching && state.retained));
        all.disabled = readOnly || !matches || !ready;
        const reason = readOnly
            ? (label ?? "") + " is read-only."
            : searching
              ? "Waiting for search results."
              : state?.status === "replacing"
                ? "Replacement in progress."
                : message || "Enter text to find.";
        replace.title = replace.disabled ? reason : "Replace the current match";
        all.title = all.disabled ? reason : "Replace all matches";
        scope.publish(store, state ?? null);
        const capture = cached;
        if (capture && state?.revision !== capture.revision) {
            queueMicrotask(() => {
                if (cached === capture) release();
            });
        }
    }
    function search() {
        if (!find && target) {
            const createWorker = options.createWorker;
            find = createFindController(target, {
                highlightMatches: !bar.hidden,
                ...(createWorker && {
                    regularExpressionBackend: createRegexFindBackend({
                        createWorker,
                        clock: doc.defaultView!
                    })
                })
            });
            unsubscribe = find.subscribe(render);
            find.setFlags(searchFlags());
            find.setQuery(query.value);
            render();
        }
        return find;
    }
    function setTarget(editor: TextEditor) {
        if (target === editor || !panes.has(editor)) return;
        release();
        target = editor;
        placeOverlay();
        if (!bar.hidden) search();
    }
    function revealCaret() {
        if (!target) return;
        const { head } = target.view.getSnapshot().selection;
        target.viewport.revealRange(head, head);
    }
    function open({ replace = false }: Readonly<{ replace?: boolean }> = {}) {
        if (!target) return;
        const { anchor, head } = target.view.getSnapshot().selection;
        const focusReplacement = replace && (!!query.value || anchor !== head);
        if (bar.hidden || target.getSnapshot().focused) {
            const seed = selectedFindQuery(target, pressed(regex));
            if (seed !== undefined && seed !== query.value) {
                query.value = seed;
                query.rows = 1;
                find?.setQuery(seed);
            }
        }
        cached = undefined;
        if (bar.hidden || replace) showReplacement(replace);
        bar.hidden = false;
        placeOverlay();
        search()?.setHighlightMatches(true);
        const input = focusReplacement && query.value && !target.getSnapshot().readOnly ? replacement : query;
        input.focus();
        input.select();
    }
    function close() {
        if (find?.acceptPreview().status !== "done") revealCaret();
        find?.setInSelection(false);
        bar.hidden = true;
        placeOverlay();
        if (find?.getSnapshot().status === "ready") {
            find.setHighlightMatches(false);
            cached = find.getSnapshot();
        } else release();
        target?.focus();
    }
    const focused = () => (bar.getRootNode() as Document | ShadowRoot).activeElement;
    query.addEventListener("input", () => {
        find?.setQuery(query.value, { preview: true });
        if (!query.value) revealCaret();
    });
    bar.onkeydown = (event) => {
        target?.keymap.handle(event);
    };
    bar.onpointerdown = (event) => {
        if (event.button !== 0) return;
        const control = (event.target as Element).closest("button");
        if (event.target === status || event.target === name) event.preventDefault();
        if (control?.disabled || control === previous || control === next) {
            event.preventDefault();
            if (!control.disabled && focused() !== replacement) query.focus({ preventScroll: true });
        }
    };
    function attach(target: TextEditor | TextComparison): () => void {
        if (!("panes" in target)) return attachPane(target);
        const first = attachPane(target.panes.working);
        try {
            const second = attachPane(target.panes.baseline);
            return () => {
                first();
                second();
            };
        } catch (error) {
            first();
            throw error;
        }
    }
    function attachPane(editor: TextEditor) {
        if (disposed) throwDisposed("Find bar");
        if (editor.signal.aborted) throwDisposed("Editor");
        if (panes.has(editor)) throw new Error("This editor is already attached to the Find bar.");
        const events = new AbortController();
        const { signal } = events;
        const owns = () => target === editor && !bar.hidden;
        function detach() {
            if (signal.aborted) return;
            events.abort();
            panes.delete(editor);
            if (overlaySize) {
                overlaySize.unobserve(editor.element);
                inset(editor, 0);
            }
            if (target === editor) {
                target = undefined;
                placeOverlay();
                release();
                render();
            }
        }
        try {
            const bindings = bindFindCommands(editor, {
                open(replace) {
                    setTarget(editor);
                    open({ replace });
                },
                navigate(direction) {
                    if (!query.value) return false;
                    setTarget(editor);
                    const current = search();
                    if (bar.hidden) cached = current?.getSnapshot();
                    current?.next(direction, { whenReady: true });
                    return true;
                },
                queryFocused: () => owns() && focused() === query,
                inSelection: { enabled: () => owns() && bar.matches(":focus-within"), run: toggleSelection },
                replaceCurrent: {
                    enabled: (from) => owns() && (from === "button" ? !replace.disabled : focused() === replacement),
                    run() {
                        if (!replace.disabled) find?.replaceCurrent(value());
                    }
                },
                replaceAll: {
                    enabled: () => owns() && !row.hidden && !all.disabled,
                    run() {
                        replacement.focus({ preventScroll: true });
                        find?.replaceAll(value());
                    }
                },
                insertLineBreak: {
                    enabled: () => owns() && (focused() === query || focused() === replacement),
                    run() {
                        const input = focused() === query ? query : replacement;
                        input.setRangeText("\n", input.selectionStart, input.selectionEnd, "end");
                        input.dispatchEvent(new Event("input", { bubbles: true }));
                    }
                },
                close: { enabled: owns, run: close },
                toolbarFocused: () => owns() && bar.matches(":focus-within")
            });
            onAbort(signal, bindings);
            panes.set(editor, detach);
            overlaySize?.observe(editor.element);
            editor.element.addEventListener("focusin", () => setTarget(editor), { signal });
            editor.signal.addEventListener("abort", detach, { once: true, signal });
            let readOnly = editor.getSnapshot().readOnly;
            const stop = editor.subscribe(() => {
                const next = editor.getSnapshot().readOnly;
                if (readOnly !== next && target === editor && find) render();
                readOnly = next;
            });
            onAbort(signal, stop);
            if (!target) setTarget(editor);
        } catch (error) {
            detach();
            throw error;
        }
        return detach;
    }
    render();
    return Object.freeze({
        element: bar,
        ...store.observable,
        metrics: () => find?.metrics() ?? null,
        attach,
        setTarget,
        open,
        close,
        dispose() {
            disposed = true;
            overlaySize?.disconnect();
            if (placementFrame !== undefined) win.cancelAnimationFrame(placementFrame);
            for (const detach of panes.values()) detach();
            store.close("Find bar");
            bar.remove();
        }
    });
}
