import { graphemeBoundaries } from "../../../src/core/graphemes.ts";
import { Workspace } from "../../../src/index.ts";
import type { FoldRange, Selection, TextEdit } from "../../../src/index.ts";
import { mountFindBar, mountTextEditor } from "../../../src/browser/index.ts";
import { inputConflictEvent } from "../../../src/browser/input-events.ts";
import { mountAnchoredOverlay } from "../../../src/browser/anchored-overlay.ts";
import { observePointerDwell } from "../../../src/browser/pointer-dwell.ts";
import type { TextEditorEditTransform, FoldDiscovery, InputConflictDetail } from "../../../src/browser/index.ts";
import type { TextEditorCommand } from "../../../src/browser/text-editor.ts";
import type { AnchoredOverlayOptions } from "../../../src/browser/anchored-overlay.ts";
import type { PointerDwellPosition } from "../../../src/browser/pointer-dwell.ts";
import { commandCorpus, corpus, corpusIds } from "../workloads.ts";
import { EditingPresentation } from "../language/presentation.ts";
import { editorSettled } from "../readiness.ts";
import type { CorpusId } from "../workloads.ts";
import "./style.css";

const workspace = new Workspace(),
    source = workspace.createTextResource({
        title: "Source",
        key: { scope: "editing", resource: "source", variant: "working" },
        text: corpus("lines-10000")
    });
const pane = (id: string) => document.getElementById(id)!;
const presentation = { primary: new EditingPresentation(), secondary: new EditingPresentation() };
const params = new URLSearchParams(location.search);
const editors = {
    primary: mountTextEditor(pane("primary"), workspace, source.documentId, {
        ariaLabel: "Primary source",
        initiallyCollapseGroup: params.get("collapse") ?? "collapsed",
        readOnly: params.has("readonly"),
        settings: { pasteLineEndings: params.get("pasteLineEndings") === "preserve" ? "preserve" : "local" }
    }),
    secondary: mountTextEditor(pane("secondary"), workspace, source.documentId, { ariaLabel: "Secondary source" })
};
editors.primary.decorations.addProvider({ order: 0, provide: presentation.primary.decorate });
editors.secondary.decorations.addProvider({ order: 0, provide: presentation.secondary.decorate });
const find = mountFindBar(pane("find"), { createWorker: () => new Worker("/regex-worker.js", { type: "module" }) });
find.attach(editors.primary);
const listeners = new AbortController();
let disposed = false;
const conflicts: InputConflictDetail[] = [];
pane("primary").addEventListener(
    inputConflictEvent,
    (event) => {
        conflicts.push((event as CustomEvent<InputConflictDetail>).detail);
    },
    { signal: listeners.signal }
);
function edit(edits: readonly TextEdit[]) {
    return workspace.edit({
        documentId: source.documentId,
        expectedRevision: workspace.document(source.documentId).revision,
        edits,
        origin: "host",
        kind: "live"
    });
}
function setText(text: string) {
    const current = workspace.document(source.documentId);
    edit([{ from: 0, to: current.buffer.length, insert: text }]);
    for (const editor of Object.values(editors)) {
        editor.view.setSelection({
            expectedRevision: workspace.document(source.documentId).revision,
            selection: { anchor: 0, head: 0 }
        });
        editor.viewport.scrollTo({ top: 0, left: 0 });
    }
}
function select(which: "primary" | "secondary", selection: Selection) {
    editors[which].view.setSelection({ expectedRevision: workspace.document(source.documentId).revision, selection });
    editors[which].viewport.revealOffset(selection.head);
}
const history = (direction: "undo" | "redo") =>
    workspace[direction]({
        documentId: source.documentId,
        expectedRevision: workspace.document(source.documentId).revision
    });
pane("workload").addEventListener(
    "change",
    (event) => {
        const id = (event.target as HTMLSelectElement).value as CorpusId;
        if (corpusIds.includes(id)) setText(corpus(id));
    },
    { signal: listeners.signal }
);
pane("end").addEventListener(
    "click",
    () => {
        const length = workspace.document(source.documentId).buffer.length;
        select("primary", { anchor: length, head: length });
        editors.primary.focus();
    },
    { signal: listeners.signal }
);
pane("undo").addEventListener("click", () => history("undo"), { signal: listeners.signal });
pane("redo").addEventListener("click", () => history("redo"), { signal: listeners.signal });
const status = () => {
    const current = workspace.document(source.documentId);
    pane("status").textContent = `${current.buffer.lineCount.toLocaleString()} lines · Revision ${current.revision}`;
};
const unsubscribe = workspace.observeDocument(source.documentId).subscribe(status);
status();
const fixture = {
    ready: true,
    graphemeBoundaries,
    setText,
    edit,
    select,
    history,
    get settled() {
        return !disposed && editorSettled(editors.primary) && editorSettled(editors.secondary);
    },
    editors,
    find,
    prepareCommandCorpus(tabs: boolean, reserveBytes: number, symbols = false) {
        const editor = editors.primary;
        setText(commandCorpus(tabs, reserveBytes, symbols));
        editors.secondary.dispose();
        editor.configure({
            minimap: true,
            language: {
                tabSize: 2,
                lineComment: "//",
                folds: { group: (line) => (line < 14_400 && line % 360 === 1 ? "collapsed" : undefined) }
            }
        });
        editor.focus();
    },
    captureInsertion: () => editors.primary.captureInsertion(),
    onEditIntent: editors.primary.onEditIntent,
    registerEditTransform: (transform: TextEditorEditTransform) => editors.primary.registerEditTransform(transform),
    discoverFolds: (folds: FoldDiscovery) => editors.primary.configure({ language: { folds } }),
    stopFoldDiscovery: () => editors.primary.configure({ language: { folds: undefined } }),
    refreshFolds: () => editors.primary.folding?.refresh(),
    foldStatus: () => editors.primary.folding?.getSnapshot(),
    setGroupCollapsed: (collapsed: boolean, group: string) =>
        collapsed ? editors.primary.folding?.collapse(group) : editors.primary.folding?.expand(group),
    pointerDwell: (listener: (point: PointerDwellPosition) => void) => observePointerDwell(editors.primary, listener),
    overlay: (element: HTMLElement, options?: AnchoredOverlayOptions) =>
        mountAnchoredOverlay(editors.primary, element, options),
    configure: editors.primary.configure,
    commands: editors.primary.commands,
    keymap: editors.primary.keymap,
    command: (command: TextEditorCommand) => editors.primary.commands.run(command),
    selectionSet: () => editors.primary.view.getSnapshot().selectionSet,
    selections: (ranges: readonly Selection[], primary = 0) =>
        editors.primary.view.setSelections({
            expectedRevision: workspace.document(source.documentId).revision,
            ranges,
            primary
        }),
    folds: (ranges: readonly FoldRange[], which: "primary" | "secondary" = "primary") => {
        const f = editors[which].view.folding;
        return f.setRanges(f.getSnapshot(), ranges);
    },
    folding: (which: "primary" | "secondary" = "primary") => editors[which].view.folding.getSnapshot(),
    conflictText: (index = conflicts.length - 1) => conflicts[index]?.attemptedText,
    focus: (which: "primary" | "secondary") => editors[which].focus(),
    onRender: (which: "primary" | "secondary", listener: () => void) => editors[which].viewport.onRender(listener),
    load: (id: CorpusId) => {
        if (!corpusIds.includes(id)) throw new RangeError("Unknown workload.");
        setText(corpus(id));
    },
    range: (from: number, to: number) => workspace.document(source.documentId).buffer.slice(from, to),
    coords: (offset: number, affinity: "before" | "after" = "after") =>
        editors.primary.viewport.coordsAt(offset, affinity),
    hit: (x: number, y: number) => editors.primary.viewport.hitTest(x, y),
    readOnly: (value: boolean) =>
        workspace.setCapabilities(source.documentId, {
            edit: value ? ["host"] : ["human", "host", "agent"],
            save: true
        }),
    closePrimary: editors.primary.dispose,
    snapshot: () => {
        const current = workspace.getSnapshot().documents.find((document) => document.documentId === source.documentId);
        const search = find.getSnapshot();
        return {
            document: current ? { revision: current.revision, length: current.buffer.length } : null,
            primary: {
                ...editors.primary.metrics(),
                viewport: editors.primary.viewport.metrics(),
                selection: editors.primary.view.getSnapshot().selection
            },
            secondary: {
                ...editors.secondary.metrics(),
                viewport: editors.secondary.viewport.metrics(),
                selection: editors.secondary.view.getSnapshot().selection
            },
            history: current ? workspace.observeHistory(source.documentId).getSnapshot() : null,
            find: search && { count: search.count, status: search.status },
            presentation: { primary: presentation.primary.snapshot(), secondary: presentation.secondary.snapshot() },
            conflicts: conflicts.map((item) => ({
                reason: item.reason,
                expectedRevision: item.expectedRevision,
                attemptedUnits: item.attemptedText.length,
                ...(item.cause instanceof Error ? { error: item.cause.message } : {})
            })),
            diagnostics: workspace.metrics(),
            disposed
        };
    },
    dispose: () => {
        if (disposed) return;
        disposed = true;
        listeners.abort();
        unsubscribe();
        find.dispose();
        Object.values(editors).forEach((editor) => editor.dispose());
        Object.values(presentation).forEach((value) => value.clear());
        workspace.release(source.documentId, { discard: true });
    }
};
window.editingFixture = fixture;
window.addEventListener(
    "pagehide",
    (event) => {
        if (!event.persisted) fixture.dispose();
    },
    { signal: listeners.signal }
);
declare global {
    interface Window {
        editingFixture: typeof fixture;
    }
}
