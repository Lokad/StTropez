import { controlButton } from "./editor-element.ts";
import { listenUntil } from "./listen.ts";
import type { TextComparison, TextComparisonSnapshot } from "./comparison.ts";
import { textExcerpt } from "../core/utf16.ts";

export function sameControlState(a: TextComparisonSnapshot, b: TextComparisonSnapshot): boolean {
    return (
        a.selectedHunk === b.selectedHunk &&
        a.canNavigate === b.canNavigate &&
        a.canRevert === b.canRevert &&
        a.scrollLinked === b.scrollLinked &&
        a.disposed === b.disposed &&
        a.alignment.enabled === b.alignment.enabled &&
        a.alignment.status === b.alignment.status &&
        a.alignment.pending === b.alignment.pending
    );
}

/** Optional presentation. Pane ownership and command validation stay with the comparison. */
export function mountComparisonControls(
    comparison: Pick<
        TextComparison,
        | "element"
        | "activePane"
        | "getSnapshot"
        | "subscribe"
        | "revertSelectedHunk"
        | "setScrollLinked"
        | "setRowsAligned"
    >,
    referencePane: HTMLElement,
    workingPane: HTMLElement
): () => void {
    const owner = comparison.element.ownerDocument;
    const element = <K extends keyof HTMLElementTagNameMap>(tag: K) => owner.createElement(tag);
    const controls = element("div");
    const listeners = new AbortController();
    const listen = listenUntil(listeners.signal);
    controls.className = "st-comparison-controls";
    const previous = navigationButton("comparison.previous-change");
    const next = navigationButton("comparison.next-change");
    const revert = controlButton(controls, "Use baseline");
    listen(
        controls,
        "pointerdown",
        (event) => {
            if (
                event.pointerType === "mouse" &&
                event.button === 0 &&
                (event.target === previous || event.target === next || event.target === revert)
            )
                event.preventDefault();
        },
        { capture: true }
    );
    function navigationButton(id: string): HTMLButtonElement {
        const control = controlButton(controls, comparison.activePane().commands.get(id)!.label);
        const hint = () => {
            control.title = comparison.activePane().keymap.getShortcuts(id).join(" or ");
        };
        listen(control, "pointerenter", hint);
        listen(control, "focus", hint);
        listen(control, "click", (event) => {
            const pane = comparison.activePane();
            if (pane.commands.run(id) && event.detail > 0) pane.focus();
        });
        hint();
        return control;
    }
    const checkbox = (label: string) => {
        const wrapper = element("label");
        const input = element("input");
        input.type = "checkbox";
        wrapper.append(input, ` ${label}`);
        controls.append(wrapper);
        return input;
    };
    const link = checkbox("Link review scrolling");
    const align = checkbox("Align review rows");
    const status = element("output");
    controls.append(status);
    const message = element("span");
    status.append(message);
    status.dataset.pendingLabel = "Updating…";
    const preview = element("div");
    preview.className = "st-comparison-preview";
    preview.setAttribute("aria-label", "Change preview");
    const panes = (["baseline", "working"] as const).map((side) => {
        const heading = element("h3");
        const section = side === "baseline" ? referencePane : workingPane;
        section.prepend(heading);
        const excerpt = element("pre");
        preview.append(excerpt);
        return { side, heading, excerpt };
    });
    const previewHint = element("span");
    previewHint.textContent = "Select a changed line to preview it.";
    preview.append(previewHint);
    comparison.element.prepend(controls);
    comparison.element.append(preview);
    const setText = (element: HTMLElement, text: string) => {
        if (element.textContent !== text) element.textContent = text;
    };
    const visible = (value: string) =>
        value.replaceAll(" ", "·").replaceAll("\t", "⇥").replaceAll("\r", "␍").replaceAll("\n", "↵\n");
    let rendered: TextComparisonSnapshot | undefined,
        hasCompletedResult = false;
    function render(): void {
        const current = comparison.getSnapshot(),
            old = rendered;
        // Cursor counters do not change this control surface or its bounded preview.
        if (
            old &&
            old.comparison.generation === current.comparison.generation &&
            old.comparison.status === current.comparison.status &&
            sameControlState(old, current)
        )
            return;
        rendered = current;
        const {
            comparison: state,
            selectedHunk: selected,
            canNavigate,
            canRevert,
            scrollLinked,
            alignment: layout,
            disposed
        } = current;
        const count = state.hunks.length,
            hunk = selected === null ? undefined : state.hunks[selected];
        const total = count.toLocaleString();
        const position = selected === null ? undefined : `${(selected + 1).toLocaleString()} of ${total}`;
        link.checked = scrollLinked;
        align.checked = layout.enabled;
        link.disabled = align.disabled = disposed || !state.baseline || !state.working;
        previous.disabled = next.disabled = !canNavigate;
        revert.disabled = !canRevert;
        revert.title = position ? `Restore change ${position} from the baseline` : "Place the caret in a change";
        for (const { heading, side } of panes) {
            setText(
                heading,
                side === "baseline"
                    ? state.baseline
                        ? `Baseline · ${state.baseline.version}`
                        : "Baseline unavailable"
                    : state.working
                      ? `Working · revision ${state.working.revision}`
                      : "Working unavailable"
            );
        }
        // A new reference or a break in the edit history cannot reuse the previous preview.
        // Buttons above already reflect the live command guards, including during a short edit.
        const retainResult =
            hasCompletedResult &&
            state.status === "running" &&
            old !== undefined &&
            state.baseline === old.comparison.baseline &&
            state.working?.change != null &&
            (state.generation === old.comparison.generation ||
                state.working.change.previousRevision === old.comparison.working?.revision);
        controls.toggleAttribute("data-updating", retainResult);
        align.title = layout.pending ? "Preparing aligned rows" : "";
        if (retainResult) {
            status.setAttribute("aria-busy", "true");
            preview.title = "Last completed comparison";
            return;
        }
        status.removeAttribute("aria-busy");
        preview.removeAttribute("title");
        hasCompletedResult = state.status === "ready";
        const described = hunk ?? (count === 1 ? state.hunks[0] : undefined);
        const detail = described?.lineEndingOnly
            ? " · line endings only"
            : described?.whitespaceOnly
              ? " · whitespace only"
              : "";
        const summary = position
            ? `Change ${position}`
            : count
              ? `${total} ${count === 1 ? "change" : "changes"}`
              : "No changes";
        const result = state.status === "ready" ? summary + detail : (state.failure ?? `Comparison ${state.status}`);
        setText(message, result + (layout.status === "failed" ? " · row alignment unavailable" : ""));
        preview.hidden = state.status !== "ready" || count === 0;
        previewHint.hidden = !!hunk;
        if (old?.selectedHunk !== selected) {
            preview.scrollTop = 0;
            preview.scrollLeft = 0;
        }
        for (const { side, excerpt } of panes) {
            excerpt.hidden = !hunk;
            const source = side === "working" ? state.working?.buffer : state.baseline?.text;
            if (!hunk || !source) {
                setText(excerpt, "");
                continue;
            }
            const range = hunk[side];
            const first = range.lineFrom + 1;
            const lines = first === range.lineTo ? `line ${first}` : `lines ${first}–${range.lineTo}`;
            const text = visible(textExcerpt(source, 160, "…", range.from, range.to));
            const label =
                range.from === range.to
                    ? side === "baseline"
                        ? "Baseline: no text removed"
                        : "Working: no text added"
                    : `${side === "baseline" ? "Baseline" : "Working"} ${lines}: ${text}`;
            setText(excerpt, label);
        }
    }
    let press: TextComparisonSnapshot | null | undefined;
    listen(revert, "pointerdown", () => {
        press = comparison.getSnapshot();
    });
    listen(revert, "keydown", (event) => {
        if (!event.repeat && (event.key === " " || event.key === "Enter")) press = comparison.getSnapshot();
    });
    listen(revert, "pointercancel", () => {
        press = undefined;
    });
    listen(revert, "blur", () => {
        if (press) press = null;
    });
    listen(revert, "click", (event) => {
        const shown = event.isTrusted ? press : undefined;
        press = undefined;
        if (shown !== null) comparison.revertSelectedHunk(shown);
    });
    listen(link, "change", () => comparison.setScrollLinked(link.checked));
    listen(align, "change", () => comparison.setRowsAligned(align.checked));
    render();
    const stop = comparison.subscribe(render);
    return () => {
        stop();
        listeners.abort();
        controls.remove();
        preview.remove();
        for (const { heading } of panes) heading.remove();
    };
}
