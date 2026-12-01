import { TextBuffer, Workspace } from "../../../src/index.ts";
import type { ComparisonTicket, Selection } from "../../../src/index.ts";
import { mountTextComparison } from "../../../src/browser/index.ts";
import { comparisonSettled } from "../readiness.ts";
import { mountReviewControls } from "./controls.ts";
import "../../../src/browser/editor.css";
import "./style.css";

const options = new URL(location.href).searchParams;
const fixedRevisions = options.get("mode") === "revisions";
const workspace = new Workspace();
const workingBuffer = TextBuffer.from("const title = 'Working';\r\n// shared separator\r\nconst count = 2;\r\n// shared boundary\r\n\treturn title;\r\n// working note\r\n");
const resource = workspace.createTextResource({
    title: "Working source",
    key: { scope: "fixture", resource: "working", variant: "source" },
    text: workingBuffer,
    serverVersion: fixedRevisions ? "saved-2" : "saved-1",
    capabilities: fixedRevisions ? { edit: [], save: false } : undefined,
});
const customControls = options.get("controls") === "host";
function mount() {
    return mountTextComparison(document.querySelector<HTMLElement>("#comparison")!, workspace, { working: resource.documentId, baseline: { buffer: TextBuffer.from("const title = 'Baseline';\r\n// shared separator\r\nconst count = 1;\r\n// shared boundary\r\n  return title;\r\n"),
            version: fixedRevisions ? "saved-1" : "reference-1" } }, { controls: !customControls });
}
const comparison = mount();
if (fixedRevisions) {
    document.querySelector("#comparison-description")!.textContent = "Saved revision 1 is on the left and revision 2 on the right. Both are read-only. Choose Next change to inspect a difference.";
    for (const button of document.querySelectorAll<HTMLButtonElement>("nav button:not(#dispose)")) button.hidden = true;
    window.addEventListener("pagehide", event => { if (!event.persisted) dispose(); });
}
const stopControls = customControls ? mountReviewControls(document.querySelector<HTMLElement>("#review-controls")!, comparison) : undefined;
const refreshes: ComparisonTicket[] = [], acceptances: ComparisonTicket[] = []; let serial = 1, result = "Ready", disposed = false;
function status() { document.querySelector("#host-status")!.textContent = fixedRevisions ? result : `${result} · ${refreshes.length} refreshes · ${acceptances.length} acceptances`; }
function begin(kind: "refresh" | "accept") { const ticket = kind === "refresh" ? comparison.controller.beginRefresh() : comparison.controller.beginAcceptance(); (kind === "refresh" ? refreshes : acceptances).push(ticket); result = `Captured ${kind} at revision ${ticket.capture.working.revision}`; status(); }
function finish(kind: "refresh" | "accept", newest = false) {
    const queue = kind === "refresh" ? refreshes : acceptances, ticket = newest ? queue.pop() : queue.shift(); if (!ticket) return false;
    const reference = { buffer: kind === "refresh" ? TextBuffer.from(`// refreshed reference ${++serial}\r\nconst count = 9;\r\n`) : ticket.capture.working.buffer, version: `reference-${++serial}` };
    const applied = ticket.complete(reference); result = `${kind} ${applied ? "applied" : "stale"}`; status(); return applied;
}
function history(direction: "undo" | "redo") { const current = workspace.document(resource.documentId); workspace[direction]({ documentId: current.documentId, expectedRevision: current.revision }); }
function dispose() {
    if (disposed) return; comparison.dispose(); stopControls?.(); disposed = true;
    if (fixedRevisions) workspace.release(resource.documentId);
    refreshes.length = acceptances.length = 0;
    for (const button of document.querySelectorAll<HTMLButtonElement>("nav button")) button.disabled = true;
    result = "Disposed"; status();
}
document.querySelector("#refresh")!.addEventListener("click", () => begin("refresh"));
document.querySelector("#finish-refresh")!.addEventListener("click", () => finish("refresh"));
document.querySelector("#finish-newest-refresh")!.addEventListener("click", () => finish("refresh", true));
document.querySelector("#accept")!.addEventListener("click", () => begin("accept"));
document.querySelector("#finish-accept")!.addEventListener("click", () => finish("accept"));
document.querySelector("#undo")!.addEventListener("click", () => history("undo")); document.querySelector("#redo")!.addEventListener("click", () => history("redo"));
document.querySelector("#dispose")!.addEventListener("click", dispose);
function setText(value: string) { const current = workspace.document(resource.documentId); return workspace.edit({ documentId: current.documentId, expectedRevision: current.revision, origin: "host", kind: "replace", edits: [{ from: 0, to: current.buffer.length, insert: value }] }); }
function snapshot() {
    const state = comparison.controller.getSnapshot(), current = workspace.document(resource.documentId);
    return { status: state.status, generation: state.generation, selection: comparison.controller.view.getSnapshot().selection, baseline: state.baseline && { epoch: state.baseline.epoch, version: state.baseline.version, length: state.baseline.buffer.length },
        working: { id: current.documentId, revision: current.revision, length: current.buffer.length, metadata: resource.metadata.getSnapshot() },
        hunks: state.hunks, history: workspace.observeHistory(current.documentId).getSnapshot(), viewId: comparison.panes.working.view.id, editor: { ...comparison.panes.working.metrics(), viewport: comparison.panes.working.viewport.metrics() }, reference: comparison.panes.baseline.viewport.metrics(),
        pending: { refreshes: refreshes.length, acceptances: acceptances.length }, comparison: comparison.metrics(), diagnostics: workspace.metrics(), result, disposed };
}
const fixture = Object.freeze({ snapshot, setText, begin, finish, dispose, review: comparison, focus: () => comparison.panes.working.focus(),
    get settled() { return !disposed && comparisonSettled(comparison); },
    select: (selection: Selection) => comparison.controller.view.setSelection({ expectedRevision: workspace.document(resource.documentId).revision, selection }),
    range: (from: number, to: number) => workspace.document(resource.documentId).buffer.slice(from, to),
    baselineRange: (from: number, to: number) => comparison.controller.getSnapshot().baseline?.buffer.slice(from, to),
    readOnly: (value: boolean) => workspace.setCapabilities(resource.documentId, { edit: value ? [] : ["human", "agent", "host"], save: true }),
    mount, history });
declare global { interface Window { comparisonFixture: typeof fixture } }
window.comparisonFixture = fixture; status();
