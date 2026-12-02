import type { DiscoveredFold, DocumentSnapshot, DocumentView, TextResourceOptions, Workspace, ComparisonBaseline } from "../src/index.ts";
import { attachEditorLanguage, mountTextComparison, type EditorLanguageOptions, type TextEditor, type TextViewport } from "../src/browser/index.ts";
import type { JsonRpcConnection, JsonValue, LspWorkspace, LspDocument, LspWorkspaceScope } from "../src/protocol/index.ts";
import type { LspSession } from "../src/protocol/lsp-session.ts";

export function providerOptions(group: string | undefined, version: string | undefined) {
    const fold: DiscoveredFold = { from: 0, to: 8, group };
    const file: TextResourceOptions = { title: "Note", text: "", serverVersion: version };
    return { fold, file };
}

export function viewportInputOwner(viewport: TextViewport) {
    // @ts-expect-error The mounted editor owns its input binding.
    viewport.bindInput(() => {});
}

export function documentReadContract(document: DocumentSnapshot, view: DocumentView): void {
    // @ts-expect-error Buffer snapshots expose no mutable text or position properties.
    document.buffer.length = 0;
    // @ts-expect-error Selection writes require the versioned view command.
    view.getSnapshot().selection.head = 0;
    // @ts-expect-error A published map's coordinate dimensions are immutable.
    if (document.change) document.change.mapping.oldLength = 0;
}

/** Raw responses establish JSON validity, not a method-specific schema. */
export function protocolResponseContract(rpc: JsonRpcConnection, session: LspSession, scope: LspWorkspaceScope, document: LspDocument): void {
    const raw: Promise<JsonValue>[] = [rpc.request("custom/value").result, session.request("custom/value").result];
    // @ts-expect-error A raw RPC response cannot acquire a caller-selected schema.
    rpc.request<{ title: string }>("custom/value");
    for (const owner of [session, scope]) {
        raw.push(owner.requestCommand("custom/command").result,
            owner.requestDocument("textDocument/hover", document, () => ({})).result);
        // @ts-expect-error Document requests cannot assert an unchecked result type.
        owner.requestDocument<{ title: string }>("textDocument/hover", document, () => ({}));
        // @ts-expect-error Command authorization does not validate its result schema.
        owner.requestCommand<{ title: string }>("custom/command");
        // @ts-expect-error Custom requests do not accept unchecked type arguments.
        owner.request<{ title: string }>("custom/value");
    }
    const scoped: Promise<import("../src/index.ts").Outcome<JsonValue, "disconnected">> = scope.request("custom/value");
    // @ts-expect-error A custom reply must be decoded before reading a method-specific schema.
    const decoded: Promise<import("../src/index.ts").Outcome<{ title: string }, "disconnected">> = scoped;
    void decoded;
    void raw;
}

/** Scope lifetime cannot be confused with shared connection lifetime. */
export function protocolScopeContract(scope: LspWorkspaceScope): void {
    void scope.ensureConnected(); scope.cancel(); scope.dispose();
    // @ts-expect-error Shared connection lifecycle belongs to the provider owner.
    scope.connect();
    // @ts-expect-error Cancelling scoped work cannot disconnect the provider.
    scope.disconnect();
    // @ts-expect-error The scope has a single teardown method.
    scope.release();
    // @ts-expect-error Only the provider owner can shut down the shared session.
    scope.shutdown();
}

export function languageAttachment(editor: TextEditor, provider: LspWorkspace, options: EditorLanguageOptions): void {
    attachEditorLanguage(editor, provider).hover.cancel();
    const scoped = attachEditorLanguage(editor, provider, { completion: false });
    scoped.hover.cancel();
    attachEditorLanguage(editor, provider, { hover: {} }).hover.cancel();
    const optional: { hover?: false } = options.hover === false ? { hover: false } : {};
    attachEditorLanguage(editor, provider, optional).hover?.cancel();
    // @ts-expect-error An optional flag can leave the controller disabled at runtime.
    attachEditorLanguage(editor, provider, optional).hover.cancel();
    // @ts-expect-error Disabled features have no controller.
    scoped.completion.cancel();
    // @ts-expect-error A runtime option may disable hover.
    attachEditorLanguage(editor, provider, options).hover.cancel();
    // @ts-expect-error Only named features can be attached.
    attachEditorLanguage(editor, provider, { hover: {}, completions: {} });
}

export function guardedEditorCalls(host: HTMLElement, workspace: Workspace, editor: TextEditor, saved: ComparisonBaseline): void {
    const { documentId, revision } = editor.document();
    mountTextComparison(host, workspace, { working: documentId, baseline: saved });
    // @ts-expect-error Only the baseline side accepts an immutable comparison buffer.
    mountTextComparison(host, workspace, { working: saved, baseline: documentId });
    editor.reveal({ from: 0, to: 0, revision });
    // @ts-expect-error Offset targets must name the revision at which they were captured.
    editor.reveal({ from: 0, to: 0 });
    // @ts-expect-error Replacing a working document requires a captured revision or an explicit latest policy.
    workspace.adoptSaved(documentId, { text: "", serverVersion: null, history: "reset" });
}
