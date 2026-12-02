import { replacementSpan } from "../core/buffer-change.ts";
import { throwError } from "../core/bounds.ts";
import { viewUnavailable, completed, stale, type Outcome } from "../core/outcome.ts";
import type { TokenizerState } from "./line-tokenizer.ts";
import { onAbort } from "./listen.ts";
import { editorElement, requireEmptyMount } from "./editor-element.ts";
import { Store } from "../core/observable.ts";
import { partitionPoint } from "../core/bound-search.ts";
import type { Observable } from "../core/observable.ts";
import { compareText } from "../core/comparison.ts";
import type {
    ComparisonBaseline,
    ComparisonController,
    ComparisonHunk,
    ComparisonSnapshot
} from "../core/comparison.ts";
import { lineContentEnd } from "../core/newlines.ts";
import { splitsSurrogatePair } from "../core/utf16.ts";
import type { DiffHunk, DiffRange } from "../core/diff.ts";
import type { TextBuffer } from "../core/text-buffer.ts";
import type { DocumentId, DocumentView, ResourceKey, TextResourceHandle, Workspace } from "../core/workspace.ts";
import type { ViewRestoreOptions, ViewState } from "./view-state.ts";
import { mountEditor } from "./text-editor.ts";
import type { EditorSettings, LinePrompt, TextEditor } from "./text-editor.ts";
import type { InlineDecoration, PresentedLine, TextViewport } from "./viewport.ts";
import { createComparisonScroll } from "./comparison-scroll.ts";
import { createComparisonAlignment } from "./comparison-alignment.ts";
import type { ComparisonAlignmentSnapshot } from "./comparison-alignment.ts";
import { mountComparisonControls, sameControlState } from "./comparison-controls.ts";
import {
    builtinKeyPriority,
    commandRegistration,
    type EditorCommand,
    type EditorCommands
} from "./command-registry.ts";
import { createComparisonPanes } from "./comparison-panes.ts";
import { createCooperativeRunner } from "./cooperative-runner.ts";

/** Set pane settings, scroll linking and optional review controls. */
export interface TextComparisonOptions<State extends TokenizerState = TokenizerState> {
    /** Label for this mount in the browser’s accessibility tree. */
    readonly ariaLabel?: string;
    /** Show the built-in comparison controls. */
    readonly controls?: boolean;
    /** Synchronize scrolling of the working and baseline panes. */
    readonly scrollLinked?: boolean;
    /** Align unchanged lines by padding the shorter side of each change. */
    readonly rowsAligned?: boolean;
    /** Initial language and viewport settings for this mount. */
    readonly settings?: EditorSettings<State>;
    /** Ask the host for a line number when the Go to Line command runs. */
    readonly requestLine?: LinePrompt;
}
export interface TextComparisonSnapshot {
    readonly comparison: ComparisonSnapshot;
    /** Ready hunk at the active caret, including an explicitly selected hunk. */
    readonly selectedHunk: number | null;
    readonly canNavigate: boolean;
    readonly canRevert: boolean;
    readonly scrollLinked: boolean;
    readonly alignment: ComparisonAlignmentSnapshot;
    readonly disposed: boolean;
}
/** Diff step durations and the current scroll and row-alignment state. */
export interface TextComparisonMetrics {
    readonly generation: number;
    readonly steps: number;
    readonly advances: number;
    readonly maxStepMs: number;
    readonly totalStepMs: number;
    readonly scrollLinked: boolean;
    readonly pendingScroll: boolean;
    readonly rowsAligned: boolean;
    readonly alignment: ComparisonAlignmentSnapshot;
    readonly disposed: boolean;
}
/** Both pane views and layout for one working resource. The reference view belongs to its captured baseline. */
export interface ComparisonViewState {
    readonly resource: ResourceKey;
    readonly working?: ViewState;
    readonly documentId: DocumentId | null;
    readonly baseline: ComparisonBaseline<TextBuffer>;
    readonly baselineView: ViewState;
    readonly scrollLinked: boolean;
    readonly rowsAligned: boolean;
}
/** Two review panes with hunk navigation and guarded reversion against the captured baseline. */
export interface TextComparison extends Observable<TextComparisonSnapshot> {
    /** Root element owned by this mount. */
    readonly element: HTMLDivElement;
    /** Headless comparison state and revision-checked actions for both panes. */
    readonly controller: ComparisonController;
    /** Commands registered for navigating and acting on the comparison. */
    readonly commands: EditorCommands;
    /** Mounted baseline and working editors. */
    readonly panes: Readonly<{ working: TextEditor; baseline: TextEditor }>;
    /** Return the editor currently targeted by comparison commands. */
    readonly activePane: () => TextEditor;
    /** Read diff step durations and alignment diagnostics. */
    readonly metrics: () => TextComparisonMetrics;
    /** Capture selection, folds and scroll anchors for later restoration. */
    readonly captureView: () => ComparisonViewState | undefined;
    /** Restore the captured pane state against the current document. */
    readonly restoreView: (
        saved: ComparisonViewState | undefined,
        options?: ViewRestoreOptions
    ) => Outcome<void, "view-unavailable">;
    /** Enable or disable synchronized scrolling between panes. */
    readonly setScrollLinked: (linked: boolean) => void;
    /** Enable or disable padding that aligns matching rows. */
    readonly setRowsAligned: (aligned: boolean) => void;
    /** Restore the selected working hunk from its current baseline. */
    readonly revertSelectedHunk: (shown?: TextComparisonSnapshot) => boolean;
    /** Read the current hunk at a zero-based index. */
    readonly hunkAt: (index: number) => ComparisonHunk | undefined;
    readonly dispose: () => void;
}

/** Refine only painted rows. A long or unpaired replacement keeps its line tint. */
function inlineChange(
    line: number,
    side: "working" | "baseline",
    hunk: DiffHunk,
    buffer: TextBuffer,
    other: TextBuffer
) {
    const range = hunk[side],
        peer = side === "working" ? hunk.baseline : hunk.working;
    const rows = range.lineTo - range.lineFrom,
        otherRows = peer.lineTo - peer.lineFrom;
    if (range.from === range.to || peer.from === peer.to || (rows <= 1 && otherRows <= 1)) return range;
    if (rows !== otherRows) return;
    const otherLine = peer.lineFrom + line - range.lineFrom;
    const start = buffer.offsetAt(line),
        end = lineContentEnd(buffer, line);
    const otherStart = other.offsetAt(otherLine),
        otherEnd = lineContentEnd(other, otherLine);
    if (end - start > 4096 || otherEnd - otherStart > 4096) return;
    const text = buffer.slice(start, end),
        otherText = other.slice(otherStart, otherEnd);
    if (text === otherText) return;
    const difference = replacementSpan(text, otherText);
    let prefix = difference.from,
        suffix = text.length - difference.to;
    if (splitsSurrogatePair(text, prefix) || splitsSurrogatePair(otherText, prefix)) prefix--;
    if (splitsSurrogatePair(text, text.length - suffix) || splitsSurrogatePair(otherText, otherText.length - suffix))
        suffix--;
    return { from: start + prefix, to: end - suffix };
}

/** Two independently virtualized panes. Hosts own reference retrieval, acceptance, saving and execution. */
export function mountTextComparison<State extends TokenizerState>(
    host: HTMLElement,
    workspace: Workspace,
    sides: Readonly<{ working: DocumentId | DocumentView; baseline: ComparisonBaseline | DocumentId | "saved" }>,
    options: TextComparisonOptions<State> = {}
): TextComparison {
    const { working: source, baseline } = sides;
    const view = typeof source === "string" ? undefined : source;
    const documentId = typeof source === "string" ? source : source.documentId;
    requireEmptyMount(host);
    const owner = host.ownerDocument,
        win = owner.defaultView;
    if (!win) throwError("Comparison requires an attached browser document.");
    let display: TextResourceHandle | undefined;
    const referenceId = typeof baseline === "string" && baseline !== "saved" ? baseline : null;
    function projectBaseline(next: ComparisonBaseline<TextBuffer>): boolean {
        if (!display) return false;
        const shown = workspace.savedBaseline(display.documentId);
        return (
            (shown.text === next.text && shown.version === next.version) ||
            workspace.adoptSaved(display.documentId, {
                expectedRevision: "latest",
                text: next.text,
                serverVersion: next.version,
                history: "reset"
            }).status === "done"
        );
    }
    const controller = compareText(
        workspace,
        documentId,
        baseline,
        view ? { view } : {},
        referenceId ? undefined : projectBaseline
    );
    const runner = createCooperativeRunner(win);
    const root = editorElement(owner, "div", "comparison");
    const panes = editorElement(owner, "div", "comparison-panes");
    root.setAttribute("role", "group");
    root.setAttribute("aria-label", options.ariaLabel ?? "Text comparison");
    const pane = () => {
        const section = owner.createElement("section");
        const content = editorElement(owner, "div", "comparison-editor");
        section.append(content);
        panes.append(section);
        return { section, content };
    };
    const referencePane = pane(),
        workingPane = pane();
    host.setAttribute("data-st-mounted", "");
    root.append(panes);
    host.append(root);
    const comparisonState = controller.getSnapshot;
    let state = comparisonState();
    let referenceBuffer = state.baseline?.text;
    let epoch = -1,
        scheduled = false,
        disposed = false;
    let measuredGeneration = -1,
        steps = 0,
        advances = 0,
        maxStepMs = 0,
        totalStepMs = 0;
    let decoratedGeneration = -1,
        decoratedStatus: string | undefined;
    function firstHunkInLines(side: "baseline" | "working", from: number, to = from + 1): DiffHunk | undefined {
        if (state.status !== "ready" && state.status !== "running") return;
        const low = partitionPoint(state.hunks.length, (index) => {
            const range = state.hunks[index]![side];
            return Math.max(range.lineFrom + 1, range.lineTo) <= from;
        });
        const hunk = state.hunks[low];
        return hunk && hunk[side].lineFrom < to ? hunk : undefined;
    }
    const decorate =
        (side: "baseline" | "working") =>
        (line: PresentedLine): readonly InlineDecoration[] => {
            if (side === "working" && line.revision !== state.working?.revision) return [];
            const hunk = firstHunkInLines(side, line.line);
            if (!hunk) return [];
            const working = state.working!.buffer,
                baseline = state.baseline!.text;
            const buffer = side === "working" ? working : baseline;
            const range = inlineChange(line.line, side, hunk, buffer, side === "working" ? baseline : working);
            if (!range) return [];
            if (range.from === range.to) {
                let at = range.from;
                // A position between CR and LF shares the painted end of the line.
                if (at === line.to + 1 && at < buffer.length && buffer.slice(line.to, at + 1) === "\r\n") at = line.to;
                return at >= line.from && at <= line.to
                    ? [{ from: at, to: at, className: "st-comparison-anchor" }]
                    : [];
            }
            if (range.from >= line.to || range.to <= line.from) return [];
            return [
                {
                    from: range.from,
                    to: range.to,
                    className: side === "baseline" ? "st-comparison-removed" : "st-comparison-added"
                }
            ];
        };
    const lineClass = (side: "baseline" | "working") => (line: PresentedLine) => {
        if (side === "working" && line.revision !== state.working?.revision) return;
        const range = firstHunkInLines(side, line.line)?.[side];
        return range && range.from < range.to ? `st-comparison-line-${side}` : undefined;
    };
    const paneOptions = {
        ...(options.settings ? { settings: options.settings } : {}),
        ...(options.requestLine ? { requestLine: options.requestLine } : {})
    };
    const sharedCommands = new Map<string, EditorCommand>();
    let mounted = false;
    const presentation = (side: "baseline" | "working") => ({
        commands: sharedCommands,
        paneClosed: (editor: TextEditor) => {
            if (mounted && (editor === working || editor === referenceEditor())) dispose();
        },
        epoch: () => comparisonState().baseline?.epoch,
        foldContainsChange: (buffer: TextBuffer, from: number, to: number) =>
            (side === "baseline" ? referenceBuffer : state.working?.buffer) === buffer &&
            firstHunkInLines(side, from, to) !== undefined,
        gutterLineCount: () => Math.max(state.working?.buffer.lineCount ?? 0, state.baseline?.text.lineCount ?? 0)
    });
    let workingMount: ReturnType<typeof mountEditor>;
    try {
        workingMount = mountEditor(
            workingPane.content,
            workspace,
            controller.view,
            {
                ...paneOptions,
                ariaLabel: "Comparison working source"
            },
            presentation("working")
        );
    } catch (error) {
        root.remove();
        host.removeAttribute("data-st-mounted");
        controller.dispose();
        throw error;
    }
    const commandScopes = [workingMount.commandScope];
    const working = workingMount.editor,
        pair = createComparisonPanes(workingMount, changed),
        referenceEditor = () => pair.reference()?.editor,
        referenceViewport = () => referenceEditor()?.viewport;
    const differences = (editor: TextEditor, side: "working" | "baseline") =>
        editor.decorations.addProvider({
            order: 10,
            provide: decorate(side),
            lineClass: lineClass(side)
        });
    const workingDiff = differences(working, "working");
    let referenceDiff: ReturnType<typeof differences> | undefined;
    const busy = (editor: TextEditor | undefined, includeDrag: boolean) => {
        const input = editor?.activity();
        return input && (input.input !== "idle" || (includeDrag && input.pendingDragScroll));
    };
    const panesIdle = (includeDrag: boolean) => !busy(working, includeDrag) && !busy(referenceEditor(), includeDrag);
    const composing = () =>
        working.activity().input === "composing" || referenceEditor()?.activity().input === "composing";
    const alignment = createComparisonAlignment(win, pair, controller.getSnapshot, changed, () => panesIdle(true));
    const scroll = createComparisonScroll(
        win,
        pair,
        controller.getSnapshot,
        () => panesIdle(false) && !alignment.snapshot().pending
    );
    let lastFocused: TextEditor | undefined;
    const activePane = () => lastFocused ?? working;
    function caretPosition(comparison: ComparisonSnapshot, pane: TextEditor) {
        const side = pane === working ? "working" : "baseline";
        const { head, anchor } = pane.view.getSnapshot().selection;
        const next = partitionPoint(comparison.hunks.length, (i) => comparison.hunks[i]![side].from <= head);
        const buffer = side === "working" ? comparison.working?.buffer : comparison.baseline?.text;
        if (!buffer || head > buffer.length) return { next, selected: null };
        const range = comparison.hunks[next - 1]?.[side];
        if (range && (head < range.to || (head === range.to && (head === range.from || anchor === range.from))))
            return { next, selected: next - 1 };
        // Opening a comparison leaves Next at the first change until the user places a caret.
        if (lastFocused || head !== 0 || anchor !== 0) {
            const line = buffer.lineAt(head > anchor ? head - 1 : head);
            for (const index of [next - 1, next]) {
                const candidate = comparison.hunks[index]?.[side];
                if (candidate && candidate.lineFrom <= line && line < candidate.lineTo)
                    return { next: index + 1, selected: index };
            }
        }
        return { next, selected: null };
    }
    const stateScope = workspace.createNotificationScope(),
        stateStore = new Store(captureState(), stateScope);
    let stopControls: (() => void) | undefined;
    function captureState(): TextComparisonSnapshot {
        const comparison = comparisonState(),
            ready = !disposed && comparison.status === "ready";
        const canNavigate =
            ready &&
            comparison.hunks.length > 0 &&
            !!referenceViewport() &&
            epoch === comparison.baseline?.epoch &&
            !composing();
        const selectedHunk =
            ready && epoch === comparison.baseline?.epoch && comparison.hunks.length
                ? caretPosition(comparison, activePane()).selected
                : null;
        const metadata = comparison.working
            ? workspace.resource(comparison.working.documentId).metadata.getSnapshot()
            : undefined;
        const access = working.getSnapshot();
        const canRevert =
            canNavigate &&
            selectedHunk !== null &&
            !access.readOnly &&
            !access.disabled &&
            metadata?.capabilities.edit.includes("human") === true;
        return Object.freeze({
            comparison,
            selectedHunk,
            canNavigate,
            canRevert,
            scrollLinked: scroll.snapshot().linked,
            alignment: alignment.snapshot(),
            disposed
        });
    }
    function publishState(): void {
        const next = captureState(),
            old = stateStore.get(),
            a = old.alignment,
            b = next.alignment;
        if (
            old.comparison === next.comparison &&
            sameControlState(old, next) &&
            a.work === b.work &&
            a.runs === b.runs &&
            a.failure === b.failure
        )
            return;
        stateScope.publish(stateStore, next);
    }
    function changed(): void {
        publishState();
        schedule();
    }
    const setScrollLinked = (value: boolean) => {
        stateScope.assertWritable();
        scroll.setLinked(value);
        publishState();
    };
    const setRowsAligned = (value: boolean) => {
        stateScope.assertWritable();
        if (value && !alignment.snapshot().enabled) scroll.setLinked(true);
        alignment.setEnabled(value);
        publishState();
    };
    function clearReference(): void {
        referenceDiff?.dispose();
        referenceDiff = undefined;
        const retiredEditor = referenceEditor();
        try {
            pair.setReference(undefined);
        } finally {
            retiredEditor?.dispose();
        }
        if (display) {
            const retired = display;
            display = undefined;
            workspace.release(retired.documentId);
        }
    }
    function render(): void {
        if (disposed) return;
        state = comparisonState();
        if (state.baseline && !referenceEditor()) {
            if (!referenceId)
                display = workspace.createTextResource({
                    title: "Comparison baseline",
                    text: state.baseline.text,
                    serverVersion: state.baseline.version,
                    capabilities: { edit: [], save: false },
                    visibility: "internal"
                });
            const mounted = mountEditor(
                referencePane.content,
                workspace,
                referenceId ?? display!.documentId,
                {
                    ariaLabel: "Comparison baseline source",
                    readOnly: true,
                    ...paneOptions
                },
                presentation("baseline")
            );
            commandScopes[1] = mounted.commandScope;
            const editor = mounted.editor;
            referenceDiff = differences(editor, "baseline");
            try {
                pair.setReference(mounted);
            } catch (error) {
                editor.dispose();
                throw error;
            }
        } else if (!state.baseline && referenceViewport()) clearReference();
        const nextEpoch = state.baseline?.epoch ?? -1;
        if (epoch !== nextEpoch) {
            if (display && state.baseline) projectBaseline(state.baseline);
            // An equal saved reference keeps the editor's existing document buffer.
            referenceBuffer = display ? workspace.document(display.documentId).buffer : state.baseline?.text;
            epoch = nextEpoch;
        }
        if (root.dataset.status !== state.status) root.dataset.status = state.status;
        alignment.update();
        scroll.update();
        const generation = String(state.generation);
        if (root.dataset.generation !== generation) root.dataset.generation = generation;
        publishState();
        // Progress-only publications change no decorations. Selection and scroll invalidate
        // their own viewports; redraw hunks once on restart, completion or expiration.
        if (state.generation !== decoratedGeneration || state.status !== decoratedStatus) {
            decoratedGeneration = state.generation;
            decoratedStatus = state.status;
            referenceDiff?.invalidate();
            workingDiff.invalidate();
        }
    }
    function schedule(): void {
        if (!disposed && !scheduled) {
            runner.schedule(step);
            scheduled = true;
        }
    }
    function step(): void {
        scheduled = false;
        if (disposed) return;
        const current = comparisonState();
        if (current.status === "running") {
            if (measuredGeneration !== current.generation) {
                measuredGeneration = current.generation;
                steps = advances = maxStepMs = totalStepMs = 0;
            }
            const start = win!.performance.now();
            stateScope.batch(() =>
                runner.slice(
                    () => {
                        const next = controller.advance(4096);
                        advances++;
                        return next;
                    },
                    (next) => !disposed && next.status === "running" && next.generation === current.generation,
                    32
                )
            );
            const elapsed = win!.performance.now() - start;
            steps++;
            totalStepMs += elapsed;
            maxStepMs = Math.max(maxStepMs, elapsed);
        }
        render();
        if (comparisonState().status === "running") schedule();
    }
    function revealHunk(index: number): boolean {
        stateScope.assertWritable();
        const current = comparisonState(),
            reference = referenceViewport();
        if (disposed || composing() || current.status !== "ready" || !Number.isSafeInteger(index)) return false;
        const hunk = current.hunks[index];
        if (!hunk || !current.working || !current.baseline || !reference || epoch !== current.baseline.epoch)
            return false;
        const target = (pane: TextViewport, range: DiffRange, buffer: TextBuffer, revision: number) => ({
            pane,
            range,
            revision,
            start: range.from === range.to ? range.from : buffer.offsetAt(range.lineFrom)
        });
        const targets = [
            target(reference, hunk.baseline, current.baseline.text, reference.view.getSnapshot().revision),
            target(working.viewport, hunk.working, current.working.buffer, current.working.revision)
        ];
        lastFocused ??= working;
        stateScope.batch(() => {
            for (const { pane, revision, start } of targets) {
                pane.view.setSelection({ expectedRevision: revision, selection: { anchor: start, head: start } });
            }
            for (const { pane, range } of targets) {
                const folds = pane.view.folding;
                folds.reveal(folds.getSnapshot(), range.from, range.to);
            }
        });
        for (const { pane, start } of targets) pane.revealOffset(start);
        render();
        return true;
    }
    function navigateFrom(pane: TextEditor, direction: -1 | 1): boolean {
        stateScope.assertWritable();
        const current = stateStore.get();
        if (!current.canNavigate || (direction !== 1 && direction !== -1)) return false;
        const { next, selected } = caretPosition(current.comparison, pane),
            count = current.comparison.hunks.length;
        const index = direction === 1 ? next % count : ((selected ?? next) + count - 1) % count;
        return revealHunk(index);
    }
    function revertSelectedHunk(shown = stateStore.get()): boolean {
        stateScope.assertWritable();
        const current = stateStore.get();
        if (
            !current.canRevert ||
            !shown.canRevert ||
            current.selectedHunk === null ||
            current.comparison !== shown.comparison ||
            current.selectedHunk !== shown.selectedHunk
        )
            return false;
        const hunk = hunkAt(current.selectedHunk);
        if (!hunk) return false;
        // Focusing the working pane can publish another selection or retire this generation.
        working.focus();
        return hunk.revert();
    }
    function hunkAt(index: number): ComparisonHunk | undefined {
        const hunk = controller.hunkAt(index);
        if (!hunk) return;
        return Object.freeze({
            ...hunk,
            revert: () => {
                stateScope.assertWritable();
                const access = working.getSnapshot();
                return !disposed && !composing() && !access.readOnly && !access.disabled && hunk.revert();
            }
        });
    }
    // A document notification can paint the working viewport before the scheduled controls.
    // Decoration queries must already see the mapped capture for that same revision.
    const unsubscribe = controller.subscribe(() => {
            state = comparisonState();
            changed();
        }),
        stopMetadata = workspace.resource(controller.view.documentId).metadata.subscribe(changed);
    function dispose(): void {
        if (disposed || stateScope.deferCleanup(dispose)) return;
        disposed = true;
        runner.cancel();
        scheduled = false;
        try {
            sharedCommands.clear();
            unsubscribe();
            stopMetadata();
            scroll.dispose();
            alignment.dispose();
            try {
                clearReference();
            } finally {
                pair.dispose();
                working.dispose();
            }
        } finally {
            try {
                controller.dispose();
            } finally {
                state = comparisonState();
                publishState();
                stateStore.close("Comparison");
                stopControls?.();
                root.remove();
                host.removeAttribute("data-st-mounted");
            }
        }
    }
    try {
        render();
        setRowsAligned(options.rowsAligned ?? true);
        setScrollLinked(options.scrollLinked ?? options.rowsAligned ?? true);
        const reference = referenceEditor();
        if (!reference) throwError("Comparison reference expired during mount.");
        mounted = true;
        const editors = Object.freeze({ working, baseline: reference });
        for (const editor of Object.values(editors)) {
            const stop = editor.view.subscribe(() => {
                if (activePane() === editor && !disposed) publishState();
            });
            onAbort(editor.signal, stop);
            editor.element.addEventListener(
                "focusin",
                () => {
                    lastFocused = editor;
                    publishState();
                },
                { signal: editor.signal }
            );
        }
        const commands: EditorCommands = Object.freeze<EditorCommands>({
            register: commandRegistration(sharedCommands, commandScopes, () => working.signal),
            get: (id, arg) => activePane().commands.get(id, arg),
            run: (id, arg) => activePane().commands.run(id, arg),
            list: () => activePane().commands.list()
        });
        for (const [id, label, key, direction] of [
            ["comparison.next-change", "Next change", "F7", 1],
            ["comparison.previous-change", "Previous change", "Shift+F7", -1]
        ] as const)
            commands.register(
                {
                    id,
                    label,
                    owner: "editor",
                    category: "Comparison",
                    enabled: () => stateStore.get().canNavigate,
                    run: (_, pane) => navigateFrom(pane, direction)
                },
                { keys: [key], priority: builtinKeyPriority.editor, repeat: true }
            );
        const review: TextComparison = Object.freeze({
            element: root,
            controller,
            commands,
            panes: editors,
            activePane,
            ...stateStore.observable,
            revertSelectedHunk,
            hunkAt,
            setScrollLinked,
            setRowsAligned,
            captureView() {
                const state = controller.getSnapshot();
                if (!state.working || !state.baseline) return;
                return Object.freeze({
                    resource: state.working.key,
                    working: working.captureView(),
                    documentId: referenceId,
                    baseline: state.baseline,
                    baselineView: reference.captureView(),
                    scrollLinked: scroll.snapshot().linked,
                    rowsAligned: alignment.snapshot().enabled
                });
            },
            restoreView(saved: ComparisonViewState | undefined, options?: ViewRestoreOptions) {
                const state = controller.getSnapshot();
                if (disposed || (saved && saved.resource !== state.working?.key)) return stale;
                if (!saved) return viewUnavailable;
                const current = view && saved.working?.folding?.viewId === view.id && options?.selection !== "captured";
                if (saved.working && !current && working.restoreView(saved.working, options).status !== "done")
                    return viewUnavailable;
                setRowsAligned(saved.rowsAligned);
                setScrollLinked(saved.scrollLinked);
                if (
                    saved.documentId !== referenceId ||
                    saved.baseline.text !== state.baseline?.text ||
                    saved.baseline.version !== state.baseline.version
                )
                    return completed;
                const { folding, verticalAnchor, horizontalAnchor, ...position } = saved.baselineView;
                const revision = reference.view.getSnapshot().revision;
                return reference.restoreView({
                    ...position,
                    ...(folding && { folding: { ...folding, documentId: reference.view.documentId, revision } }),
                    ...(verticalAnchor &&
                        verticalAnchor.revision === folding?.revision && {
                            verticalAnchor: { ...verticalAnchor, revision }
                        }),
                    ...(horizontalAnchor &&
                        horizontalAnchor.revision === folding?.revision && {
                            horizontalAnchor: { ...horizontalAnchor, revision }
                        })
                }).status === "done"
                    ? completed
                    : viewUnavailable;
            },
            metrics: () => {
                const { linked, pending } = scroll.snapshot();
                const rows = alignment.snapshot();
                return Object.freeze({
                    generation: measuredGeneration,
                    steps,
                    advances,
                    maxStepMs,
                    totalStepMs,
                    scrollLinked: linked,
                    pendingScroll: pending,
                    rowsAligned: rows.enabled,
                    alignment: rows,
                    disposed
                });
            },
            dispose
        });
        if (options.controls !== false) {
            stopControls = mountComparisonControls(review, referencePane.section, workingPane.section);
        }
        schedule();
        return review;
    } catch (error) {
        dispose();
        throw error;
    }
}
