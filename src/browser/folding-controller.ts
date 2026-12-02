import { builtinKeyPriority } from "./command-registry.ts";
import { emptyList } from "../core/empty-list.ts";
import { Store, type Observable } from "../core/observable.ts";
import { lineContentEnd } from "../core/newlines.ts";
import { reconcileFoldRanges } from "../core/fold-discovery.ts";
import type { DiscoveredFold } from "../core/fold-discovery.ts";
import type { DocumentSnapshot, DocumentView } from "../core/workspace.ts";
import type { TextEditor } from "./text-editor.ts";
import { createFoldRegions, foldSummary, matchingFoldIds, revealSelectionFolds } from "../core/folding.ts";
import { commandBudget, createCooperativeRunner } from "./cooperative-runner.ts";
import { hasPendingInput, requireLanguageView } from "./captured-view.ts";
import type { KernelCursor, KernelStatus } from "../core/kernel-cursor.ts";

export interface FoldDiscoveryBatch {
    readonly ranges: readonly DiscoveredFold[];
    readonly isCurrent?: () => boolean;
}
export type FoldDiscoveryCursor = KernelCursor<
    Readonly<{ status: KernelStatus; result: readonly DiscoveredFold[] | null; failure: string | null }>
>;
export type FoldDiscoveryResult = readonly DiscoveredFold[] | FoldDiscoveryCursor | FoldDiscoveryBatch;
export type FoldDiscovery = (
    document: DocumentSnapshot,
    signal: AbortSignal,
    tabSize: number
) => FoldDiscoveryResult | Promise<FoldDiscoveryResult>;
const foldLabels = {
    "fold.collapse": "Collapse block",
    "fold.expand": "Expand block",
    "fold.collapse-all": "Collapse group",
    "fold.expand-all": "Expand group"
} as const;
export type FoldCommand = keyof typeof foldLabels;
export interface FoldingStatus {
    readonly status: "pending" | "ready" | "failed" | "disposed";
    readonly revision: number;
    readonly regions: number;
    readonly collapsed: number;
    readonly groups: readonly string[];
    readonly message: string;
}

export interface FoldingController extends Observable<FoldingStatus> {
    /** Collapse discovered folds in the specified group or across all groups. */
    readonly collapse: (group?: string) => boolean;
    /** Expand discovered folds in the specified group or across all groups. */
    readonly expand: (group?: string) => boolean;
    /** Restart fold discovery against the current text. */
    readonly refresh: () => void;
    readonly dispose: () => void;
}

const discoveredViews = new WeakSet<DocumentView>();

/** One discovery policy for one retained view. Providers own syntax; the editor owns fold projection. */
export function attachFolding(
    editor: TextEditor,
    discover: FoldDiscovery,
    initiallyCollapseGroup?: string
): FoldingController {
    const { workspace, view } = editor,
        win = editor.element.ownerDocument.defaultView!;
    requireLanguageView(editor);
    if (editor.commands.get("fold.collapse"))
        throw new Error("Dispose the owner of fold.collapse before attaching folding.");
    const notifications = workspace.createNotificationScope();
    const cell = new Store<FoldingStatus>(
        Object.freeze({
            status: "pending",
            revision: editor.document().revision,
            regions: 0,
            collapsed: 0,
            groups: emptyList,
            message: "Discovering folds…"
        }),
        notifications
    );
    const listeners = new AbortController(),
        runner = createCooperativeRunner(win);
    let disposed = false;
    let job:
        | { document: DocumentSnapshot; abort: AbortController; pumping?: boolean; cursor?: FoldDiscoveryCursor }
        | undefined;
    const available = () => !disposed && !editor.signal.aborted && workspace.ownsDocumentView(view);
    const publish = (status: FoldingStatus["status"], message = "") => {
        const folds = view.folding.getSnapshot(),
            summary = foldSummary(folds.index);
        notifications.publish(
            cell,
            Object.freeze({
                status,
                revision: folds.revision,
                regions: summary.count,
                collapsed: folds.index.collapsedCount,
                groups: summary.groups,
                message
            })
        );
    };
    const release = (capture: NonNullable<typeof job>) => {
        const cursor = capture.cursor;
        delete capture.cursor;
        cursor?.dispose();
    };
    const cancel = () => {
        runner.cancel();
        const previous = job;
        job = undefined;
        previous?.abort.abort();
        if (previous && !previous.pumping) release(previous);
    };
    const later = runner.schedule;
    const current = (capture: NonNullable<typeof job>) => {
        if (job !== capture || !available()) return false;
        const document = editor.document();
        return document.buffer === capture.document.buffer && document.revision === capture.document.revision;
    };
    const fail = (capture: NonNullable<typeof job>, error: unknown) => {
        if (!current(capture)) return;
        cancel();
        publish("failed", error instanceof Error ? error.message : "Fold discovery failed.");
    };
    const accept = (capture: NonNullable<typeof job>, ranges: readonly DiscoveredFold[], authority?: () => boolean) => {
        if (!current(capture)) return;
        if (authority && !authority()) {
            fail(capture, new Error("Fold provider capture expired."));
            return;
        }
        if (hasPendingInput(editor)) {
            later(() => accept(capture, ranges, authority), 16);
            return;
        }
        try {
            const before = view.folding.getSnapshot(),
                buffer = capture.document.buffer;
            const group = discoveredViews.has(view) ? undefined : initiallyCollapseGroup;
            const matched = reconcileFoldRanges(buffer, ranges, before.regions, group);
            const regions = createFoldRegions(buffer, matched, before.regions);
            const planned =
                regions === before.regions
                    ? regions
                    : revealSelectionFolds(buffer, regions, view.getSnapshot().selectionSet, before.index);
            if (!view.folding.setRanges(before, planned)) throw new Error("Fold discovery target changed.");
            discoveredViews.add(view);
            job = undefined;
            publish("ready");
        } catch (error) {
            fail(capture, error);
        }
    };
    const pump = (capture: NonNullable<typeof job>) => {
        if (!current(capture)) return;
        try {
            const result = runner.slice(
                () => {
                    capture.pumping = true;
                    try {
                        return capture.cursor!.next(commandBudget.cursorUnits);
                    } finally {
                        capture.pumping = false;
                    }
                },
                (result) => result.status === "running" && current(capture),
                commandBudget.foldCalls
            );
            if (!current(capture)) {
                release(capture);
                return;
            }
            if (result.status === "running") later(() => pump(capture), 0);
            else if (result.status === "ready" && result.result !== null) {
                release(capture);
                accept(capture, result.result);
            } else fail(capture, new Error(result.failure ?? "Fold discovery ended without a result."));
        } catch (error) {
            if (!current(capture)) release(capture);
            else fail(capture, error);
        }
    };
    const start = () => {
        if (!available()) {
            cancel();
            return;
        }
        if (hasPendingInput(editor)) {
            later(start, 16);
            return;
        }
        const capture = { document: editor.document(), abort: new AbortController() };
        job = capture;
        void Promise.resolve()
            .then(() =>
                current(capture)
                    ? discover(capture.document, capture.abort.signal, editor.settings().language.tabSize)
                    : []
            )
            .then((result) => {
                if (!current(capture)) {
                    if ("next" in result) result.dispose();
                    return;
                }
                if (Array.isArray(result)) accept(capture, result);
                else if ("ranges" in result) accept(capture, result.ranges, result.isCurrent);
                else {
                    job!.cursor = result as FoldDiscoveryCursor;
                    pump(job!);
                }
            })
            .catch((error) => fail(capture, error));
    };
    const refresh = () => {
        if (!available()) return;
        cancel();
        publish("pending", "Discovering folds…");
        later(start, 100);
    };
    const commandTargets = (command: FoldCommand, group?: string) => {
        const collapsed = command.startsWith("fold.expand");
        const atCaret = !command.endsWith("-all");
        const line = atCaret ? editor.document().buffer.lineAt(view.getSnapshot().selection.head) : undefined;
        return matchingFoldIds(view.folding.getSnapshot().index, collapsed, group, line);
    };
    const runCommand = (command: FoldCommand, group: unknown, activate = true): boolean => {
        notifications.assertWritable();
        if (group !== undefined && typeof group !== "string") return false;
        const before = view.folding.getSnapshot();
        const collapse = command.startsWith("fold.collapse");
        let candidates = [...commandTargets(command, group)];
        if (!command.endsWith("-all")) {
            const chosen = collapse ? candidates.at(-1) : candidates[0];
            candidates = chosen ? [chosen] : [];
        }
        if (!candidates.length) return false;
        const applied = view.folding.setCollapsed(before, candidates, collapse, { moveHiddenCarets: activate });
        if (applied && activate) {
            // A nonempty selection can intentionally end in the hidden body.
            const buffer = editor.document().buffer;
            const head = view.getSnapshot().selection.head;
            const hidden = view.folding.getSnapshot().index.hiddenBy(buffer.lineAt(head));
            editor.viewport.revealOffset(hidden ? lineContentEnd(buffer, hidden.lineFrom) : head);
            editor.focus();
        }
        return applied;
    };
    const registrations: (() => void)[] = [];
    try {
        for (const id of Object.keys(foldLabels) as FoldCommand[]) {
            registrations.push(
                editor.commands.register({
                    id,
                    label: foldLabels[id],
                    owner: "editor",
                    category: "Folding",
                    enabled: (group) =>
                        available() &&
                        !hasPendingInput(editor) &&
                        (group === undefined || typeof group === "string") &&
                        !commandTargets(id, group).next().done,
                    run: (group) => runCommand(id, group)
                })
            );
        }
        editor.keymap.bind("Mod+Shift+[", "fold.collapse", { shared: true, priority: builtinKeyPriority.editor });
        editor.keymap.bind("Mod+Shift+]", "fold.expand", { shared: true, priority: builtinKeyPriority.editor });
    } catch (error) {
        for (const registration of registrations) registration();
        throw error;
    }
    const document = workspace.observeDocument(view.documentId);
    let observed = document.getSnapshot()!.revision;
    const stopDocument = document.subscribe(() => {
        const next = document.getSnapshot();
        if (!next) {
            cancel();
            return;
        }
        if (next.revision !== observed) {
            observed = next.revision;
            refresh();
        }
    });

    const stopFolds = view.folding.subscribe(() => {
        if (!disposed) publish(cell.get().status, cell.get().message);
    });
    const dispose = () => {
        if (disposed || notifications.deferCleanup(dispose)) return;
        cell.close("Folding controller", () => {
            disposed = true;
            for (const registration of registrations) registration();
            cancel();
            listeners.abort();
            stopDocument();

            stopFolds();
            publish("disposed");
        });
    };
    editor.signal.addEventListener("abort", dispose, { once: true, signal: listeners.signal });
    refresh();
    return Object.freeze({
        ...cell.observable,
        collapse: (group?: string) =>
            available() && !hasPendingInput(editor) && runCommand("fold.collapse-all", group, false),
        expand: (group?: string) =>
            available() && !hasPendingInput(editor) && runCommand("fold.expand-all", group, false),
        refresh: () => {
            notifications.assertWritable();
            refresh();
        },
        dispose
    });
}
