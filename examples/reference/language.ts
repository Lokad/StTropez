import { attachEditorLanguage, type TextEditor } from "sttropez/browser";
import type { LspWorkspace } from "sttropez/protocol";

export function bindLanguage(editor: TextEditor, provider: LspWorkspace) {
    const problems = document.querySelector<HTMLElement>("#diagnostics")!;
    const language = attachEditorLanguage(editor, provider, {
        autoConnect: false,
        completion: { automatic: false, list: true },
        diagnostics: {},
        hover: { popup: true },
        signature: { popup: true },
        occurrences: {},
        navigation: { chooser: {} },
        colors: { picker: true },
        rename: { popup: true },
        codeActions: { popup: true }
    });
    function renderDiagnostics() {
        problems.replaceChildren(
            ...language.diagnostics.getSnapshot().diagnostics.map((item) => {
                const button = document.createElement("button");
                button.textContent = item.message;
                button.onclick = () => item.select();
                return button;
            })
        );
    }
    const stop = language.diagnostics.subscribe(renderDiagnostics);
    renderDiagnostics();
    return () => {
        stop();
        language.dispose();
        problems.replaceChildren();
    };
}
