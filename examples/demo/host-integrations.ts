import { attachEditorLanguage, BrowserLspWorkspace, isEditorIdle, type TextEditor } from "sttropez/browser";
import type { LanguageConfiguration, LineTokenizer } from "sttropez/browser";
import { createRpcTransportPair, JsonRpcConnection, type LspPosition } from "sttropez/protocol";
import type { DemoFile, DemoProject } from "./project.ts";
import { CleanupScope } from "../shared/cleanup-scope.ts";
import { HostTablePaste } from "../shared/table-paste.ts";
import type { HostSourceNotes } from "../shared/source-notes.ts";
import type { DemoSymbolTarget } from "./symbols.ts";

export const exampleTable = "sku\tquantity\nA-100\t12\nB-200\t8\n";
const ruleTokenizer: LineTokenizer<null> = {
    initialState: () => null,
    tokenize(line) {
        const decorations = [
            ...line.text.matchAll(
                /#[^\n]*|"(?:""|[^"\n])*"|\b(?:dataset|columns|row|rule|when|emit)\b|\b\d+(?:\.\d+)?\b/g
            )
        ].map((match) => ({
            from: line.from + match.index,
            to: line.from + match.index + match[0].length,
            className: match[0].startsWith("#")
                ? "demo-token-comment"
                : match[0].startsWith('"')
                  ? "demo-token-string"
                  : /^\d/.test(match[0])
                    ? "demo-token-number"
                    : "demo-token-keyword"
        }));
        return { endState: null, decorations };
    }
};

export function hostConfiguration(tabSize: number, insertSpaces: boolean): LanguageConfiguration {
    return {
        tokenizer: ruleTokenizer,
        tabSize,
        insertSpaces,
        lineComment: "#",
        pairs: [
            { open: "(", close: ")" },
            { open: "[", close: "]" }
        ],
        enter: ({ buffer, from }) => ({
            indent: buffer
                .slice(Math.max(buffer.offsetAt(buffer.lineAt(from)), from - 256), from)
                .trimEnd()
                .endsWith(":")
                ? 1
                : 0
        })
    };
}

function attachDatasetHelp(scope: CleanupScope, editor: TextEditor, status: HTMLElement) {
    const wire = createRpcTransportPair(queueMicrotask);
    const peer = new JsonRpcConnection(wire.server, {
        schedule(delay, callback) {
            const timer = setTimeout(callback, delay);
            return () => clearTimeout(timer);
        }
    });
    scope.defer(() => peer.dispose());
    peer.onRequest("initialize", () => ({ capabilities: { hoverProvider: true, textDocumentSync: 2 } }));
    peer.onRequest("textDocument/hover", (params) => {
        const { position } = params as { position: LspPosition };
        const buffer = editor.document().buffer;
        if (position.line >= buffer.lineCount) return null;
        const line = buffer.line(position.line).text;
        const keyword = /^(\s*)dataset\b/.exec(line);
        if (!keyword) return null;
        const end = keyword[0].length;
        const start = keyword[1]!.length;
        if (position.character < start || position.character > end) return null;
        return {
            range: { start: { line: position.line, character: start }, end: { line: position.line, character: end } },
            contents: {
                kind: "markdown",
                value: 'A **dataset** names a table and declares its columns.\n\n~~~rules\ndataset Inventory:\n  columns sku, quantity\n  row "A-100", 12\n~~~'
            }
        };
    });
    const provider = new BrowserLspWorkspace(editor.workspace, {
        connect: async () => wire.client,
        features: ["textDocument/hover"],
        markdownDocumentation: true
    });
    scope.defer(() => provider.dispose());
    const language = attachEditorLanguage(editor, provider, {
        completion: false,
        signature: false,
        navigation: false,
        colors: false,
        codeActions: false,
        rename: false,
        diagnostics: false,
        serverCommands: false,
        occurrences: false,
        links: false
    });
    scope.defer(language.dispose);
    void provider.connect().catch(() => {
        if (provider.getSnapshot().phase !== "disposed") status.textContent = "Dataset help is unavailable.";
    });
}

function mountNotes(
    model: HostSourceNotes,
    project: DemoProject,
    file: DemoFile,
    editor: TextEditor,
    open: (target: DemoSymbolTarget) => void
) {
    const owner = editor.element.ownerDocument,
        layer = owner.createElement("div"),
        events = new AbortController(),
        nodes = new Map<number, HTMLElement>();
    const observed = project.workspace.observeDocument(file.resource.documentId);
    // Sample-owned linkage: note labels and file names are host policy, not editor syntax.
    const inventory =
        file.name === "workflow.rules"
            ? project.files.find((candidate) => candidate.name === "inventory.csv")
            : undefined;
    layer.className = "demo-source-notes";
    layer.setAttribute("aria-label", "Host source notes");
    owner.body.append(layer);
    const render = () => {
        const doc = observed.getSnapshot();
        const state = model.state.getSnapshot();
        if (doc && state.revision !== doc.revision) return;
        const box = editor.element.getBoundingClientRect();
        const shown = new Set<number>();
        if (doc && editor.element.isConnected)
            for (const note of state.notes) {
                const point = editor.viewport.coordsAt(note.range.from);
                if (!point || point.top < box.top || point.top + point.height > box.bottom) continue;
                const folded = editor.view.folding.getSnapshot().index.hiddenBy(doc.buffer.lineAt(note.range.from));
                const destination = note.text === "Inventory source" ? inventory : undefined;
                const text = note.text + (destination ? ` → ${destination.name}` : "") + (folded ? " · folded" : "");
                let node = nodes.get(note.id);
                if (!node) {
                    node = owner.createElement(destination ? "button" : "span");
                    node.className = "demo-source-note";
                    if (destination) {
                        const link = node as HTMLButtonElement,
                            workspace = project.workspace;
                        const document = workspace.document(destination.resource.documentId);
                        link.type = "button";
                        link.title = `Open ${destination.name}`;
                        link.onclick = () => {
                            if (
                                !link.isConnected ||
                                !(editor.workspace === workspace && isEditorIdle(editor)) ||
                                !workspace.ownsDocumentView(destination.view) ||
                                workspace.observeDocument(document.documentId).getSnapshot()?.revision !==
                                    document.revision
                            )
                                return;
                            open({ documentId: document.documentId, revision: document.revision, from: 0, to: 0 });
                        };
                    }
                    nodes.set(note.id, node);
                    layer.append(node);
                }
                if (node.textContent !== text) node.textContent = text;
                node.dataset.note = String(note.id);
                node.dataset.line = String(doc.buffer.lineAt(note.range.from) + 1);
                node.style.top = `${point.top}px`;
                node.style.right = `${Math.max(12, innerWidth - box.right + 24)}px`;
                node.style.maxWidth = `${Math.max(80, box.width * 0.4)}px`;
                shown.add(note.id);
            }
        for (const [id, node] of nodes)
            if (!shown.has(id)) {
                node.onclick = null;
                node.remove();
                nodes.delete(id);
            }
    };
    const stop = model.state.subscribe(render),
        stopFolds = editor.view.folding.subscribe(render);
    const stopRender = editor.viewport.onRender(render);
    window.addEventListener("resize", render, { signal: events.signal });
    render();
    return () => {
        events.abort();
        stopRender();
        stop();
        stopFolds();
        for (const node of nodes.values()) node.onclick = null;
        layer.remove();
        nodes.clear();
    };
}

/** The sample composes the public editor hooks; formatting, UI and note content stay in the host. */
export function mountHostIntegrations(
    project: DemoProject,
    file: DemoFile,
    editor: TextEditor,
    controls: Readonly<{
        mode: HTMLSelectElement;
        insert: HTMLButtonElement;
        annotate: HTMLButtonElement;
        status: HTMLElement;
    }>,
    open: (target: DemoSymbolTarget) => void
) {
    const table = new HostTablePaste(),
        events = new AbortController(),
        model = project.notesFor(file);
    const setFormat = (format: string) => {
        controls.mode.value = format;
        table.setEnabled(format === "csv");
    };
    const renderStatus = () => {
        controls.status.textContent = table.state.getSnapshot().message;
    };
    const insert = () => {
        if (controls.mode.value === "csv") table.insertTable("source", exampleTable);
        else {
            const capture = editor.captureInsertion();
            controls.status.textContent = capture?.insert(exampleTable)
                ? "Inserted literal tab-separated example text. Undo restores your selection."
                : "Finish pending input before inserting.";
        }
        editor.focus();
    };
    const annotate = () => {
        if (!isEditorIdle(editor)) return;
        editor.captureView();
        const selected = editor.view.getSnapshot();
        const added = model.add(
            selected.revision,
            Math.min(selected.selection.anchor, selected.selection.head),
            Math.max(selected.selection.anchor, selected.selection.head),
            "Host note"
        );
        controls.status.textContent = added
            ? "Added a source note. It follows edits and folded lines; deleting its range removes it."
            : "The note could not be added (64-note limit).";
        editor.focus();
    };
    const scope = new CleanupScope();
    try {
        scope.defer(() => {
            controls.status.textContent = "";
        });
        scope.defer(mountNotes(model, project, file, editor, open));
        if (file.name === "workflow.rules") attachDatasetHelp(scope, editor, controls.status);
        scope.defer(table.attach("source", editor));
        scope.defer(table.state.subscribe(renderStatus));
        scope.defer(() => events.abort());
        const noteKey = "Ctrl+Alt+M",
            formatKey = "Ctrl+Alt+V";
        scope.defer(
            editor.commands.register(
                { id: "host.note.add", label: controls.annotate.textContent!, run: annotate },
                { keys: [noteKey] }
            )
        );
        scope.defer(
            editor.commands.register(
                {
                    id: "host.paste.toggle",
                    label: "Switch paste format",
                    run: () => {
                        setFormat(controls.mode.value === "csv" ? "literal" : "csv");
                    }
                },
                { keys: [formatKey] }
            )
        );
        controls.annotate.title = noteKey;
        controls.mode.title = formatKey + " switches format";
        controls.annotate.addEventListener("click", () => editor.commands.run("host.note.add"), {
            signal: events.signal
        });
        controls.mode.addEventListener(
            "change",
            () => {
                setFormat(controls.mode.value);
                editor.focus();
            },
            { signal: events.signal }
        );
        controls.insert.addEventListener("click", insert, { signal: events.signal });
        setFormat(controls.mode.value);
        renderStatus();
        return { dispose: scope.dispose };
    } catch (error) {
        return scope.rollback(error);
    }
}
