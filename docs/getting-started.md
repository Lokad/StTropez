# Getting started

To try an existing app, [run the reference host](#try-the-reference-host).
To embed StTropez yourself, [build a checklist editor](#open-the-first-editor).
The two examples are independent. If you use React, see [Mount an editor in React](#mount-an-editor-in-react).

## Try the reference host

[Start the demo server](../README.md#try-the-demo) and open the
[reference app](http://127.0.0.1:4173/reference/). Edit `quote.ts` and open **Changes**.
Choose **Save** and reload to check that your edit survived. Choose **Connect language server**
to try completion and quick fixes.

## Open the first editor

Create a directory called `site`. Copy the contents of the [NuGet package’s](packaging.md)
`assets/` directory into `site/sttropez/`. If you’re working from source, run `npm ci` and
`npm run build` in the repository root and copy the contents of `dist/` instead.

Save the following as `site/app.js`. The workspace holds the text of `tasks.md`.
The editor displays it inside the page’s `<main>` element.

```js file=app.js
import { Workspace } from "sttropez";
import { isEditorIdle, mountTextEditor } from "sttropez/browser";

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

Save the page as `site/index.html`. The import map tells the browser where to find the modules.
Give the editor a height so it has room to scroll.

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

From `site/`, run `python3 -m http.server 8000 --bind 127.0.0.1` and open
[the checklist](http://127.0.0.1:8000/). Type a task and undo it. Reloading discards edits until
you [add Save](#save-the-working-text).

<a id="add-features-to-a-browser-ide"></a>

## Open a second document

Append the following JavaScript blocks to `site/app.js` in order. The tokenizer goes in its own file,
`site/checklist.js`. Reload the page after each step.

First, add a helper for toolbar buttons. Before closing a pane, check that the editor has finished
handling input. For example, the user may be partway through typing an accented letter.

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

/** @param {import("sttropez/browser").TextEditor} pane */
const canLeave = pane => {
    if (isEditorIdle(pane)) return true;
    output.textContent = "Finish editing before leaving the pane.";
    return false;
};
```

### Switch and move tabs

Create `notes.md` in the same workspace. It has its own text and Undo history.
Mount its editor the first time someone chooses **Notes**.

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

Choose **Notes**, type a reminder and switch back to **Checklist**. Choose **Dock notes** to see both
files side by side. Moving Notes keeps its editor and selection.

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

### Close a tab and keep its draft

Choose **Review close**, then **Close notes**. Reopen **Notes** and undo your last edit.
Closing the tab disposes its editor but leaves the document in the workspace.

Try editing Notes between the two clicks. The confirmation applies only to the tab and revision
you reviewed, so you’ll be asked to review the change again.

```js file=app.js
/** @type {{ tab: ReturnType<typeof openNotes>, revision: number } | undefined} */
let closing;
button("Review close", () => {
    if (!notesTab) return;
    const state = notes.getSnapshot();
    if (!state) return;
    closing = { tab: notesTab, revision: state.revision };
    output.textContent = notes.metadata.getSnapshot().dirty ? "Close notes and keep the draft?" : "Close notes?";
});
button("Close notes", () => {
    if (!closing || !canLeave(closing.tab.editor)) return;
    const current = closing.tab === notesTab && closing.revision === notes.getSnapshot()?.revision;
    closing = undefined;
    if (!current) {
        output.textContent = "Notes changed. Review close again.";
        return;
    }
    notesTab?.editor.dispose();
    notesTab = undefined;
    showChecklist();
    output.textContent = "Notes closed.";
});
```

## Show the checklist in two panes

Mount another editor with the same document ID. Place the caret on different lines in each pane.
Type in one and undo in the other. The edit appears in both panes, and each keeps its own caret.

```js file=app.js
const second = document.createElement("section");
second.id = "split";
document.getElementById("panes")?.after(second);
const split = mountTextEditor(second, workspace, file.documentId, {
    ariaLabel: "Checklist split", settings: { minimap: true }
});
```

### Check an edit before applying it

Choose **Propose task**, edit the checklist, then choose **Apply task**. The proposal refers to a
position in an older revision, so the workspace rejects it. Propose the task again and apply it
without editing. **Undo** removes the new task.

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
    const result = workspace.undo({
        documentId: file.documentId,
        expectedRevision: workspace.document(file.documentId).revision
    });
    if (result.status === "refused" && result.reason === "input-pending") {
        output.textContent = "Finish typing and try again.";
    }
});
```

## Plug in a standalone tokenizer

Save this block as `site/checklist.js`. The tokenizer colors the marker at the beginning of each task.
It uses `line.from` because decoration offsets count from the start of the document. Each line is
independent, so this tokenizer can return `null` for its state.

```js file=checklist.js
/** @type {import("sttropez/browser").LineTokenizer<null>} */
export const checklist = {
    initialState: () => null,
    tokenize(line) {
        const prefix = line.text.slice(0, 5).toLowerCase();
        const className = prefix === "- [ ]" ? "open-task" : prefix === "- [x]" ? "done-task" : undefined;
        return { endState: null, decorations: className ? [{ from: line.from, to: line.from + 5, className }] : [] };
    }
};
```

Back in `site/app.js`, apply the same language settings to both panes. Change `- [ ]` to `- [x]`.
The marker changes color in both views. For syntax that spans lines, see the
[stateful tokenizer](viewport.md#color-lines-with-a-stateful-lexer).

```js file=app.js
import { checklist } from "./checklist.js";

const settings = { language: {
    tokenizer: checklist, tabSize: 2, insertSpaces: true, blockComment: { open: "<!--", close: "-->" }
} };
editor.configure(settings);
split.configure(settings);
```

### Paste a list

Paste tab-separated cells into either checklist pane. Each cell becomes a task.
One Undo removes the whole list.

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

## Save the working text

Show “unsaved” in the page title when the checklist differs from the last saved copy.
Save writes only the checklist. Closing the workspace or reloading the page discards the notes.

```js file=app.js
const showDirty = () => {
    document.title = file.metadata.getSnapshot().dirty ? name + " (unsaved)" : name;
};
const stopDirty = file.metadata.subscribe(showDirty);
showDirty();
```

Choose **Save** and reload. Your edit should reappear. This example uses the text in
`sessionStorage` as its version. A backend can supply a version number or ETag instead.
[Save and conflicts](workspace.md#save-and-conflicts)

```js file=app.js

/** @type {import("sttropez/browser").TextComparison | undefined} */
let review;
/** @type {import("sttropez").ComparisonBaseline | "saved"} */
let baseline = "saved";
button("Save", async () => {
    const capture = workspace.captureSave(file.documentId);
    if (capture.status !== "done") {
        output.textContent = capture.reason;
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
            baseline = { text: result.serverVersion, version: result.serverVersion };
            review?.controller.replaceBaseline(baseline);
            output.textContent = "The saved checklist changed. Choose Compare saved to review it.";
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

### Count open tasks

Add a line starting with `- [ ] ` and choose **Run**. The count includes edits you haven’t saved.

```js file=app.js
const marker = "- [ ] ";
button("Run", () => {
    const draft = file.getSnapshot();
    if (!draft) return;
    const count = draft.text().split("\n").filter(line => line.startsWith(marker)).length;
    output.textContent = `${count} open tasks`;
});
```

### Compare saved and working text

Edit a task and choose **Compare saved**. The saved version appears on the left and your draft on
the right. Choose **Save** again. The comparison updates in place.

If the stored text changed before your save, the left pane shows the competing copy. Each browser
tab has separate `sessionStorage`. To try competing saves across tabs, use the
[reference app](examples.md#host-workflows).

```js file=app.js
import { mountTextComparison } from "sttropez/browser";

const reviewHost = document.getElementById("review");
if (!reviewHost) throw new Error("Missing review container.");
button("Compare saved", () => {
    if (!review) {
        review = mountTextComparison(reviewHost, workspace, { working: file.documentId, baseline });
    }
    review.activePane().focus();
});
```

## Connect a language server

Run `npm run demo` in the repository while the checklist server is running. The demo server provides
a small language server for testing. For your own server, replace the URL with its WebSocket endpoint
and [configure UTF-16 positions](language-server.md).

```js file=app.js
import { BrowserLspWorkspace, attachEditorLanguage, openWebSocketTransport } from "sttropez/browser";

const endpoint = "ws://127.0.0.1:4173/lsp-fixture";
const provider = new BrowserLspWorkspace(workspace, {
    connect: signal => openWebSocketTransport(endpoint, { signal })
});
```

Attach language features to the first checklist pane. Choose **Connect**, put the caret on a blank
line in that pane and press Ctrl+Space. The test server offers `sample` and `sampleWithImport`.
Use the arrow keys to select a suggestion and Enter to accept it.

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
button("Connect", async () => {
    const result = await provider.connect();
    if (result.status === "failed") languageStatus.textContent = String(result.error);
});
```

## Close the workspace

Choose **Close** with unsaved edits. Cancel the prompt to keep working, or confirm to discard them.
Check for unfinished input first, stop listeners and close the editors before releasing the documents.

```js file=app.js
button("Close", () => {
    const panes = [editor, split, notesTab?.editor, review?.panes.working, review?.panes.baseline];
    if (panes.some(pane => pane && !canLeave(pane))) return;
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

## Mount an editor in React

This example stands on its own. Create one callback ref per pane. React supplies the container when
it mounts the pane and passes `null` when it removes it.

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

Create the view with `workspace.createDocumentView(file.documentId)`. Reuse the same ref across renders
so React keeps the editor mounted. Dispose the view when you can discard its selection and folds.
[React fixture](../tests/fixtures/hosts/react-main.tsx)

[Runnable examples](examples.md#development-routes) · [Device support](README.md#support-matrix)
