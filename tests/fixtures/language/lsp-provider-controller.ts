import { fixtureRequests, type FixturePolicy } from "./fixture-requests.ts";
import { attachEditorLanguage } from "../../../src/browser/index.ts";
import type { CompletionControllerOptions, TextEditor } from "../../../src/browser/index.ts";
import { HostCell } from "../../../examples/shared/observable.ts";
import type { LspScopeAccess, LspWorkspace } from "../../../src/protocol/index.ts";

type ProviderOptions = { connectOnOpen?: boolean } & Pick<CompletionControllerOptions, "canCapture">;
export type LspProviderOptions = ProviderOptions & Readonly<{ provider: LspWorkspace;
    beforeRequest?: (session: LspScopeAccess, configuration: FixturePolicy<"malformed" | "failure">) => Promise<unknown> }>;
export type LspProviderController = ReturnType<typeof createLspProviderController>;
export type LspProviderFactory = (editor: TextEditor, options: ProviderOptions) => LspProviderController;

/** Development-only fault/delay controls around the same public editor integration. */
export function createLspProviderController(editor: TextEditor, options: LspProviderOptions) {
    const fixture = fixtureRequests<"malformed" | "failure">("fixture");
    const language = attachEditorLanguage(editor, options.provider, {
        diagnostics: options,
        completion: { ...options, list: true, prepareCompletion: async session => {
            const policy = fixture.take();
            await options.beforeRequest?.(session, policy);
        } },
    });
    const connect = () => { void options.provider.connect().catch(() => {}); };
    if (options.connectOnOpen !== false) connect();
    const { completion: controller, diagnostics } = language;
    const read = () => ({ ...controller.getSnapshot(), ...diagnostics.getSnapshot() } as const);
    const cell = new HostCell(read()), update = () => cell.set(read());
    const stopCompletion = controller.subscribe(update), stopDiagnostics = diagnostics.subscribe(update);
    return Object.freeze({ ...controller, ...cell.observable, connect,
        disconnect: () => { controller.cancel(); options.provider.disconnect(); },
        setDelay: fixture.setDelay,
        dispose: () => { stopCompletion(); stopDiagnostics(); language.dispose(); } });
}
