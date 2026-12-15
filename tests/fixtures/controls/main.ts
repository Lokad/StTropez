import { Workspace } from "sttropez";
import {
    attachEditorLanguage,
    attachIconPicker,
    BrowserLspWorkspace,
    mountFindBar,
    mountTextComparison,
    mountTextEditor,
    openWebSocketTransport
} from "sttropez/browser";
import "sttropez/editor.css";

const workspace = new Workspace();
const name = "colors.ts";
const file = workspace.createTextResource({
    title: name,
    key: { scope: "controls", resource: name, variant: "working" },
    text: 'const accent = "#5fae99";\nuse(accent);',
    uri: "file:///colors.ts",
    languageId: "typescript"
});
export const editor = mountTextEditor(document.querySelector("main")!, workspace, file.documentId);
export { mountCatalog } from "./icons.ts";
editor.configure<boolean>({
    language: {
        tokenizer: {
            initialState: () => false,
            tokenize(line, insideComment) {
                const comment = insideComment || line.text.trimStart().startsWith("/*");
                return {
                    endState: comment && !line.text.includes("*/"),
                    decorations: comment ? [{ from: line.from, to: line.to, className: "fixture-comment" }] : []
                };
            }
        }
    }
});
const find = mountFindBar(document.querySelector("#find")!);
find.attach(editor);
const provider = new BrowserLspWorkspace(workspace, {
    connect: (signal) =>
        openWebSocketTransport(new URL("/lsp-fixture", location.href.replace(/^http/, "ws")).href, { signal })
});
const language = attachEditorLanguage(editor, provider, {
    colors: { control: true },
    reviewCommandEdit: () => false,
    codeActions: {
        commandPolicy: ({ command }) => (command === "fixture.status" ? { kind: "server" } : null)
    },
    linkPolicy: {
        canOpenLink: (uri) => uri.startsWith("file:///"),
        openLink: (uri) => {
            editor.element.dataset.openedLink = uri;
        }
    },
    hover: { control: true }
});
void provider.connect().then((result) => {
    if (result.status === "failed") editor.element.dataset.connectionError = String(result.error);
});
window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    language.dispose();
    provider.dispose();
    find.dispose();
    editor.dispose();
});

/** Read the shortcut reference from the same mounted controls the host can inspect. */
export function readDefaultShortcuts() {
    const container = document.createElement("div");
    document.body.append(container);
    editor.configure({ language: { folds: true } });
    const icons = attachIconPicker(editor, { targets: () => [], draw() {} });
    let comparison: ReturnType<typeof mountTextComparison> | undefined;
    try {
        comparison = mountTextComparison(container, workspace, {
            working: file.documentId,
            baseline: {
                text: workspace.document(file.documentId).buffer,
                version: "saved"
            }
        });
        const rows = new Map<string, { id: string; category: string; keys: readonly string[] }>();
        for (const pane of [editor, comparison.panes.working]) {
            for (const { id, owner, category } of pane.commands.list()) {
                if (owner !== "editor" || rows.has(id)) continue;
                const keys = pane.keymap.getShortcuts(id);
                rows.set(id, { id, category, keys });
            }
        }
        return [...rows.values()];
    } finally {
        icons.dispose();
        comparison?.dispose();
        editor.configure({ language: { folds: undefined } });
        container.remove();
    }
}
