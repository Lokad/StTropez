# Getting started

Build a two-pane checklist editor with shared text and Undo, a saved baseline and a separate caret in each
pane.

## Use

Try the [reference host](http://127.0.0.1:4173/reference/) with `npm run demo`. Edit `quote.ts`, open
**Changes**, choose **Save** and reload. **Connect language server** enables completion and
fixes in the working pane.

### Open the first editor

Start `site/app.js` with the working document. This session-storage example uses the saved text itself as a version
so a later save can detect a competing write. A backend can supply a version or ETag instead.

```js file=app.js
import { Workspace } from "sttropez";
import { mountTextEditor } from "sttropez/browser";

const workspace = new Workspace();
const name = "tasks.md";
const readSaved = () => sessionStorage.getItem(name) ?? "- [ ] Review the draft\n";
const openedText = readSaved();
const file = workspace.createTextResource({
    title: name,
    text: openedText,
    serverVersion: openedText,
    uri: "file:///tasks.md",
    languageId: "markdown",
});

const primary = document.querySelector("main");
if (!primary) throw new Error("Missing <main>.");
const editor = mountTextEditor(primary, workspace, file.documentId, { ariaLabel: name });
editor.focus();
```

Copy the package’s `assets/` contents (or `dist/` after `npm ci` and `npm run build`) to `site/sttropez/`.
Save this as `site/index.html`.

```html
<!doctype html>
<meta charset="utf-8">
<title>Checklist editor</title>
<link rel="stylesheet" href="./sttropez/editor.css">
<style>
  #panes { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); }
  main, #notes, #split, #review:not(:empty) { height: 16rem; min-width: 0; }
  .open-task { color: #e9a85c; }
  .done-task { color: #68bc98; }
</style>
<script type="importmap">
{ "imports": {
  "sttropez": "./sttropez/index.js",
  "sttropez/browser": "./sttropez/browser/index.js",
  "sttropez/protocol": "./sttropez/protocol/index.js"
} }
</script>
<nav></nav>
<div id="panes"><main></main><aside id="notes" hidden></aside></div>
<div id="review"></div>
<output></output>
<script type="module" src="./app.js"></script>
```

From `site/`, run `python -m http.server 8000` and open `http://localhost:8000/`.

### Add features to a browser IDE

Append the following blocks to `app.js` in order, except for the tokenizer marked `checklist.js`. The resource reports pending input across all its panes.

```js file=app.js
const controls = new AbortController();
const toolbar = document.querySelector("nav");
const output = document.querySelector("output");
if (!toolbar || !output) throw new Error("Missing toolbar or output.");

/** @param {string} label @param {() => unknown} command */
const button = (label, command) => {
    const item = document.createElement("button");
    item.textContent = label;
    item.addEventListener("click", command, { signal: controls.signal });
    toolbar.append(item);
};

/** @param {import("sttropez").TextResourceHandle} resource */
const editsReady = resource => {
    if (!resource.metadata.getSnapshot().inputPending) return true;
    output.textContent = "An edit is pending. Try again when it finishes.";
    return false;
};
const checklistReady = () => editsReady(file);
```

#### Switch and move tabs

**Notes** and **Checklist** switch panes. **Dock notes** displays both.

```js file=app.js
const notes = workspace.createTextResource({
    title: "notes.md",
    text: "",
});
const notesHost = document.querySelector("aside");
if (!notesHost) throw new Error("Missing notes pane.");
const openNotes = () => {
    return { pane: "main", editor: mountTextEditor(notesHost, workspace, notes.documentId, { ariaLabel: "notes.md" }) };
};
/** @type {ReturnType<typeof openNotes> | undefined} */
let notesTab;
```

```js file=app.js
const showChecklist = () => {
    primary.hidden = false;
    notesHost.hidden = notesTab?.pane !== "side";
    editor.focus();
};
button("Checklist", showChecklist);
button("Notes", () => {
    notesTab ??= openNotes();
    primary.hidden = notesTab?.pane === "main";
    notesHost.hidden = false;
    notesTab.editor.focus();
});
button("Dock notes", () => {
    if (!notesTab) return;
    notesTab.pane = "side";
    showChecklist();
});
```

#### Close a tab and keep its draft

**Review close** targets the Notes tab. Moving the tab preserves the prompt. An edit or replacement expires
it. Reopen Notes to recover its draft and history.

```js file=app.js
/** @type {{ tab: ReturnType<typeof openNotes>, revision: number } | undefined} */
let closing;
button("Review close", () => {
    if (!notesTab) return;
    const state = notes.getSnapshot();
    closing = { tab: notesTab, revision: state.revision };
    output.textContent = state.metadata.dirty ? "Close notes and keep the draft?" : "Close notes?";
});
button("Close notes", () => {
    if (!closing || !editsReady(notes)) return;
    const current = closing.tab === notesTab && closing.revision === notes.getSnapshot().revision;
    closing = undefined;
    if (!current) { output.textContent = "Notes changed. Review close again."; return; }
    notesTab?.editor.dispose();
    notesTab = undefined;
    showChecklist();
    output.textContent = "Notes closed.";
});
```

#### Propose an edit, apply it later, and undo

**Apply task** checks the revision captured by **Propose task**.

```js file=app.js
/** @type {(() => import("sttropez").EditResult) | undefined} */
let proposal;
button("Propose task", () => {
    const before = workspace.document(file.documentId);
    const end = before.buffer.length;
    const newline = end > 0 && before.buffer.slice(end - 1, end) !== "\n" ? "\n" : "";
    proposal = () => workspace.edit({ documentId: before.documentId, expectedRevision: before.revision,
        origin: "host", edits: [{ from: end, to: end, insert: newline + "- [ ] New task\n" }] });
    output.textContent = "Append an unchecked task?";
});
button("Apply task", () => {
    if (!proposal) return;
    const result = proposal();
    if (result.status === "refused" && result.reason === "input-pending") {
        output.textContent = "Finish typing and try again.";
        return;
    }
    output.textContent = result.status === "done" ? "Task added." : "File changed. Propose again.";
    proposal = undefined;
});
button("Undo", () => {
    const result = workspace.undo({ documentId: file.documentId, expectedRevision: workspace.document(file.documentId).revision });
    if (result.status === "refused" && result.reason === "input-pending") output.textContent = "Finish typing and try again.";
});
```

<a id="split-the-view-and-color-tokens"></a>

#### Plug in a standalone tokenizer

Save the tokenizer as `site/checklist.js`. It colors checklist markers outside fenced code blocks.
The state remembers the opening fence character and length so a shorter fence inside the block cannot close it.

```js file=checklist.js
/** @typedef {{ readonly marker: string, readonly width: number }} Fence */
/** @type {Fence} */
const outside = { marker: "", width: 0 };
/** @type {import("sttropez/browser").LineTokenizer<Fence>} */
export const checklist = {
    initialState: () => outside,
    sameState: (a, b) => a.marker === b.marker && a.width === b.width,
    tokenize(line, state) {
        const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.text);
        const run = fence?.[1] ?? "";
        if (state.width) {
            const closes = run.startsWith(state.marker) && run.length >= state.width && !fence?.[2]?.trim();
            return { endState: closes ? outside : state, decorations: [] };
        }
        if (run) return { endState: { marker: run.charAt(0), width: run.length }, decorations: [] };
        const prefix = line.text.slice(0, 5).toLowerCase();
        const className = prefix === "- [ ]" ? "open-task" : prefix === "- [x]" ? "done-task" : undefined;
        return { endState: outside, decorations: className ? [{ from: line.from, to: line.from + 5, className }] : [] };
    }
};
```

Use the same language settings in both panes.

```js file=app.js
import { checklist } from "./checklist.js";

const settings = { language: {
    tokenizer: checklist, tabSize: 2, insertSpaces: true, blockComment: { open: "<!--", close: "-->" }
} };
editor.configure(settings);
const second = document.createElement("section");
second.id = "split";
document.getElementById("panes")?.after(second);
const split = mountTextEditor(second, workspace, file.documentId, {
    ariaLabel: "Checklist split", settings: { ...settings, minimap: true }
});
```

#### Paste a list

Paste tab-separated cells into either pane to insert checklist rows in one Undo step.

```js file=app.js
for (const pane of [editor, split]) {
    const stop = pane.registerPasteHandler(data => {
        const text = data.getData("text/plain");
        if (!text.includes("\t")) return;
        const cells = text.split(/\t|\r?\n/).filter(Boolean);
        return target => target.insert(cells.map(cell => "- [ ] " + cell).join("\n"));
    });
    controls.signal.addEventListener("abort", stop, { once: true });
}
```

#### Save the working text

Show unsaved changes in the title.

```js file=app.js
const showDirty = () => { document.title = file.metadata.getSnapshot().dirty ? name + " (unsaved)" : name; };
const stopDirty = file.metadata.subscribe(showDirty);
showDirty();
```

Use the text stored in this tab as its version. On conflict, **Compare saved** shows the competing text. The workspace runs writes for each document in capture order.
[Save and conflicts](workspace.md#save-and-conflicts)

```js file=app.js
import { TextBuffer } from "sttropez";

/** @type {import("sttropez/browser").TextComparison | undefined} */
let review;
/** @type {import("sttropez").ComparisonBaseline | "saved"} */
let baseline = "saved";
button("Save", async () => {
    const capture = workspace.captureSave(file.documentId);
    if (capture.status !== "done") {
        output.textContent = capture.status === "refused" ? capture.reason : "Review the current version.";
        return;
    }
    try {
        const result = await capture.value.run(submission => {
            const stored = readSaved();
            if (stored !== submission.expectedServerVersion && stored !== submission.text) {
                return { kind: "conflict", serverVersion: stored };
            }
            sessionStorage.setItem(name, submission.text);
            return { kind: "saved", serverVersion: submission.text };
        });
        if (result.kind === "conflict") {
            baseline = { buffer: TextBuffer.from(result.serverVersion), version: result.serverVersion };
            review?.controller.replaceBaseline(baseline);
            output.textContent = "Another view saved first. See Compare saved.";
        } else {
            baseline = "saved";
            review?.controller.replaceBaseline(baseline);
            output.textContent = "Saved";
        }
    } catch (error) {
        output.textContent = String(error);
    }
});
```

#### Run a check on the draft

**Run** counts unchecked tasks starting with the checklist marker.

```js file=app.js
const marker = "- [ ] ";
button("Run", () => {
    if (!checklistReady()) return;
    const draft = file.getSnapshot();
    if (draft.state !== "ready") return;
    const count = draft.text().split("\n").filter(line => line.startsWith(marker)).length;
    output.textContent = `${count} open tasks`;
});
```

#### Compare saved and working text

Keep the review mounted when Save refreshes the baseline.

```js file=app.js
import { mountTextComparison } from "sttropez/browser";

const reviewHost = document.getElementById("review");
if (!reviewHost) throw new Error("Missing review container.");
button("Compare saved", () => {
    if (!checklistReady()) return;
    if (!review) {
        review = mountTextComparison(reviewHost, workspace, { working: file.documentId, baseline });
    }
    review.activePane().focus();
});
```

#### Connect a language server

For a local provider, start `npm run demo` in the repository and set `endpoint` below to
`new URL("ws://127.0.0.1:4173/lsp-fixture")` when serving the tutorial over HTTP. The fixture offers
completion for the open file. For an application server, use its WebSocket URL and UTF-16 positions.
[Protocol](language-server.md)

```js file=app.js
import { BrowserLspWorkspace, attachEditorLanguage, openWebSocketTransport } from "sttropez/browser";

const endpoint = new URL("/lsp", location.href);
endpoint.protocol = location.protocol === "https:" ? "wss:" : "ws:";
const provider = new BrowserLspWorkspace(workspace, {
    connect: signal => openWebSocketTransport(endpoint.href, { signal })
});
```

Choose **Connect**, focus the first pane and press Ctrl+Space. Use the arrows and Enter to accept a
suggestion.

```js file=app.js
const language = attachEditorLanguage(editor, provider);
const { completion, diagnostics } = language;
const languageStatus = document.createElement("output");
toolbar.append(languageStatus);
const showLanguage = () => {
    const state = completion.getSnapshot();
    languageStatus.textContent = diagnostics.getSnapshot().diagnostics[0]?.message ?? state.reason ?? state.status;
};
const stopLanguage = completion.subscribe(showLanguage);
const stopDiagnostics = diagnostics.subscribe(showLanguage);
button("Connect", () => provider.connect().catch(error => { languageStatus.textContent = String(error); }));
```

## Contract

Edits and Undo advance the revision. Undo to the saved text marks the file clean.

## Host responsibilities

Before closing, check both documents for pending input and confirm whether to discard unsaved text.
Close the separately mounted review and editors, then release the documents.

```js file=app.js
button("Close", () => {
    if (!checklistReady() || !editsReady(notes)) return;
    const dirty = file.metadata.getSnapshot().dirty || notes.metadata.getSnapshot().dirty;
    if (dirty && !window.confirm("Discard unsaved changes and close the workspace?")) return;
    controls.abort();
    stopDirty();
    stopLanguage();
    stopDiagnostics();
    review?.dispose();
    split.dispose();
    notesTab?.editor.dispose();
    editor.dispose();
    provider.dispose();
    workspace.release(file.documentId, { discard: dirty });
    workspace.release(notes.documentId, { discard: dirty });
    toolbar.replaceChildren();
});
```

### Mount an editor in React

Create one callback ref per host pane.

```tsx
import type { DocumentView, Workspace } from "sttropez";
import { mountTextEditor, type TextEditor } from "sttropez/browser";

export function createEditorRef(workspace: Workspace, view: DocumentView) {
    let editor: TextEditor | undefined;
    return (element: HTMLDivElement | null) => {
        editor?.dispose();
        editor = element ? mountTextEditor(element, workspace, view) : undefined;
    };
}

export function EditorPane({ bind }: { bind: ReturnType<typeof createEditorRef> }) {
    return <div ref={bind} style={{ height: "20rem" }} />;
}
```

Create the view with `workspace.createDocumentView(file.documentId)`. Pass the same ref to `EditorPane`
across renders and dispose the view when retiring the pane.
[React fixture](../tests/fixtures/hosts/react-main.tsx)

[Runnable examples](examples.md#development-routes) · [Device support](README.md#support-matrix)
