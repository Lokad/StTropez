import { TextBuffer, Workspace, type SaveReview } from "sttropez";
import type { ComparisonViewState, TextComparison } from "sttropez/browser";
import {
    BrowserLspWorkspace,
    inputConflictEvent,
    isEditorIdle,
    mountFindBar,
    mountTextComparison,
    mountTextEditor,
    openWebSocketTransport
} from "sttropez/browser";
import { bindLanguage } from "./language.js";
import { referenceStorage, type SavedCopy, type StorageMode } from "./storage.js";

const name = "quote.ts";
const initial = `export const accent = "#5fae99";

export function quote(price: number, quantity: number) {
    // TODO: round the final amount.
    const subtotal = price * quantity;
    return subtotal;
}

export const total = quote(24, 3);
`;
const storage = referenceStorage(initial);
const pane = document.querySelector<HTMLElement>("#pane")!;
const find = mountFindBar(document.querySelector<HTMLElement>("#search")!, {
    placement: "overlay",
    createWorker: () => new Worker(new URL("./regex-worker.js", import.meta.url), { type: "module" })
});
document.querySelector("#find")!.addEventListener("click", () => find.open());
const saved = document.querySelector<HTMLOutputElement>("#saved")!;
const saveReviewed = document.querySelector<HTMLButtonElement>("#save-reviewed")!;
const adopt = document.querySelector<HTMLButtonElement>("#adopt")!;
const compareVersions = document.querySelector<HTMLInputElement>("#compare-versions")!;
let competing: (SavedCopy & { buffer: TextBuffer }) | undefined;
let pending = 0;
const loseReply = document.querySelector<HTMLInputElement>("#lose-reply")!;
let closed = false;
let opened: SavedCopy = { text: initial, version: "initial" };
try {
    opened = storage.read();
} catch {
    saved.value = "Saved storage is unavailable";
}

const workspace = new Workspace();
const file = workspace.createTextResource({
    title: name,
    text: opened.text,
    serverVersion: opened.version,
    uri: "file:///reference/quote.ts",
    languageId: "typescript"
});
const view = workspace.createDocumentView(file.documentId);
const settings = { minimap: true, bracketMatching: true, language: { tabSize: 4, lineComment: "//", folds: {} } };
const provider = new BrowserLspWorkspace(workspace, {
    workspaceEdits: true,
    connect(signal) {
        const url = new URL("/lsp-fixture", location.href);
        url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
        return openWebSocketTransport(url.href, { signal });
    }
});
const project = provider.createScope();
let languageEnabled = false;
let savedReview: ComparisonViewState | undefined;

function mount(review: boolean) {
    let comparison: TextComparison | undefined;
    if (review) {
        comparison = mountTextComparison(
            pane,
            workspace,
            { working: view, baseline: competing ?? "saved" },
            { settings }
        );
    }
    const editor = comparison?.panes.working ?? mountTextEditor(pane, workspace, view, { ariaLabel: name, settings });
    (comparison ?? editor).commands.register(
        {
            id: "source.save",
            label: "Save",
            run() {
                save();
            }
        },
        { keys: ["Mod+s"] }
    );
    function showReviewSave() {
        saveReviewed.hidden = adopt.hidden = !comparison || !competing;
        saveReviewed.disabled = adopt.disabled = pending > 0 || comparison?.controller.getSnapshot().status !== "ready";
    }
    const stopReview = comparison?.controller.subscribe(showReviewSave);
    showReviewSave();
    find.attach(comparison ?? editor);
    let stopLanguage: (() => void) | undefined;
    function enableLanguage() {
        stopLanguage ??= bindLanguage(editor, provider);
    }
    if (languageEnabled) enableLanguage();
    return {
        editor,
        comparison,
        enableLanguage,
        showReviewSave,
        dispose() {
            stopReview?.();
            stopLanguage?.();
            editor.dispose();
        }
    };
}

function showRejectedInput(event: Event) {
    const detail = (event as CustomEvent).detail;
    if (detail?.documentId === file.documentId && typeof detail.attemptedText === "string") {
        saved.value = "Rejected input: " + detail.attemptedText;
    }
}
pane.addEventListener(inputConflictEvent, showRejectedInput);
let current = mount(false);
const connect = document.querySelector<HTMLButtonElement>("#connect")!;
const connection = document.querySelector<HTMLOutputElement>("#connection")!;
const disconnect = document.querySelector<HTMLButtonElement>("#disconnect")!;
function renderConnection() {
    const { phase, error } = provider.getSnapshot();
    const ready = phase === "ready";
    document.querySelector<HTMLElement>("#tools")!.hidden = !ready;
    connect.disabled = phase !== "disconnected";
    disconnect.disabled = phase === "disconnected";
    connection.value = error ?? (ready ? "Connected" : connect.disabled ? "Connecting…" : "");
}
const stopConnection = provider.subscribe(renderConnection);
connect.onclick = () => {
    focusActivePane();
    project.attachDocument(file.documentId);
    languageEnabled = true;
    current.enableLanguage();
    void provider.connect().catch(renderConnection);
};
disconnect.onclick = () => provider.disconnect();
const pendingNotice = "An edit is pending. Try again when it finishes.";
function showSaveState() {
    saved.value = competing
        ? "The saved copy changed. Review it in Changes."
        : file.metadata.getSnapshot().dirty
          ? "Unsaved changes"
          : "No unsaved changes";
}
function editPending() {
    return !isEditorIdle(current.editor);
}
function readyForHostAction() {
    if (editPending()) {
        saved.value = pendingNotice;
        return false;
    }
    if (saved.value === pendingNotice) showSaveState();
    return true;
}
function focusActivePane() {
    (current.comparison?.activePane() ?? current.editor).focus();
}
function switchView(review: boolean) {
    if (Boolean(current.comparison) !== review) {
        if (!readyForHostAction()) return;
        const captured = current.comparison?.captureView();
        if (captured) savedReview = captured;
        current.dispose();
        current = mount(review);
        if (savedReview && current.comparison)
            current.comparison.restoreView(
                { ...savedReview, working: current.editor.captureView() },
                { selection: "current" }
            );
    }
    document.querySelector("#source")!.setAttribute("aria-pressed", String(!review));
    document.querySelector("#changes")!.setAttribute("aria-pressed", String(review));
    focusActivePane();
}
const stopDirty = workspace.onDocumentChange(file.documentId, showSaveState);
function presentPeer(copy: SavedCopy) {
    if (competing?.version !== copy.version) {
        competing = { ...copy, buffer: TextBuffer.from(copy.text) };
        current.comparison?.controller.replaceBaseline(competing);
    }
    current.showReviewSave();
    showSaveState();
}
function poll() {
    if (closed || pending || compareVersions.checked) return;
    try {
        const copy = storage.read();
        if (copy.version !== file.metadata.getSnapshot().serverVersion) presentPeer(copy);
    } catch (error) {
        saved.value = error instanceof Error ? error.message : "Cannot read saved copy";
    }
}
function save(review?: SaveReview): boolean {
    const capture = workspace.captureSave(file.documentId, review);
    if (capture.status !== "done") {
        saved.value =
            capture.status === "stale"
                ? "Review the current version before saving."
                : capture.reason === "input-pending"
                  ? pendingNotice
                  : "Save unavailable (" + capture.reason + ")";
        return false;
    }
    const ticket = capture.value;
    const mode: StorageMode = {
        compareVersions: compareVersions.checked,
        loseReply: loseReply.checked
    };
    loseReply.checked = false;
    const issuer = current.editor;
    pending++;
    current.showReviewSave();
    saved.value = "Saving…";
    void (async () => {
        try {
            const result = await ticket.run((submission) => {
                if (closed) throw new Error("Host closed");
                if (!mode.compareVersions) {
                    const latest = storage.read();
                    if (latest.version !== submission.expectedServerVersion && latest.text !== submission.text) {
                        return { kind: "conflict", serverVersion: latest.version };
                    }
                }
                return storage.write(submission, mode);
            });
            if (closed) return;
            if (result.kind === "conflict") {
                presentPeer(storage.read());
                if (issuer === current.editor && !current.comparison && !editPending()) switchView(true);
            } else {
                if (competing) {
                    competing = undefined;
                    current.comparison?.controller.replaceBaseline("saved");
                }
                saved.value = file.metadata.getSnapshot().dirty ? "Saved. Later edits are unsaved." : "Saved";
            }
        } catch (error) {
            if (!closed) saved.value = error instanceof Error ? error.message : "Save failed";
        } finally {
            pending--;
            if (!closed) current.showReviewSave();
        }
    })();
    return true;
}
document.querySelector("#source")!.addEventListener("click", () => switchView(false));
document.querySelector("#changes")!.addEventListener("click", () => switchView(true));
document.querySelector("#save")!.addEventListener("click", () => {
    if (save()) focusActivePane();
});
function reviewed() {
    const state = current.comparison?.controller.getSnapshot();
    if (
        pending ||
        !competing ||
        state?.status !== "ready" ||
        !state.working ||
        state.baseline?.buffer !== competing.buffer ||
        !readyForHostAction()
    )
        return;
    try {
        const latest = storage.read();
        if (latest.version === competing.version) return { copy: competing, revision: state.working.revision };
        presentPeer(latest);
    } catch (error) {
        saved.value = error instanceof Error ? error.message : "Cannot read saved copy";
    }
    current.editor.focus();
}
saveReviewed.addEventListener("click", () => {
    const review = reviewed();
    if (
        review &&
        save({
            revision: review.revision,
            serverVersion: review.copy.version
        })
    )
        current.editor.focus();
});
adopt.addEventListener("click", () => {
    const review = reviewed();
    if (!review) return;
    const result = workspace.adoptSaved(file.documentId, {
        text: review.copy.buffer,
        serverVersion: review.copy.version,
        expectedRevision: review.revision,
        history: "record"
    });
    if (result.status === "done") {
        competing = undefined;
        current.comparison?.controller.replaceBaseline("saved");
        saved.value = "Using saved copy";
        current.showReviewSave();
        current.editor.focus();
    }
});
let polling: number | undefined;
function configurePolling() {
    clearInterval(polling);
    if (!compareVersions.checked) {
        poll();
        polling = window.setInterval(poll, 1000);
    }
}
configurePolling();
compareVersions.addEventListener("change", configurePolling);
window.addEventListener("focus", poll);
function beforeUnload(event: BeforeUnloadEvent) {
    if (pending || file.metadata.getSnapshot().dirty || editPending()) event.preventDefault();
}
window.addEventListener("beforeunload", beforeUnload);
window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    closed = true;
    clearInterval(polling);
    window.removeEventListener("focus", poll);
    window.removeEventListener("beforeunload", beforeUnload);
    stopConnection();
    stopDirty();
    current.dispose();
    pane.removeEventListener(inputConflictEvent, showRejectedInput);
    find.dispose();
    provider.dispose();
    view.dispose();
    workspace.release(file.documentId, { discard: true });
});
