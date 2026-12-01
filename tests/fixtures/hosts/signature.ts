import { disabledLanguageFeatures } from "../../helpers/language-options.ts";
import { fixtureRequests, type FixturePolicy } from "../language/fixture-requests.ts";
import { onSourceFocus } from "./source-focus.ts";
import { attachPanelSession } from "./editor-attachment.ts";
import { CleanupScope } from "../../../examples/shared/cleanup-scope.ts";
import type { DocumentId } from "../../../src/index.ts";
import { attachEditorLanguage } from "../../../src/browser/index.ts";
import type { HostHoverTools } from "./hover.ts";
import type { SignatureController, SignatureSnapshot, TextEditor } from "../../../src/browser/index.ts";
import type { LspPrepare, LspWorkspace } from "../../../src/protocol/index.ts";
import type { SignatureInput } from "../language/signature.ts";
import { HostCell } from "../../../examples/shared/observable.ts";

type SignatureFault = NonNullable<SignatureInput["fault"]>;
export type SignatureHostOptions = Readonly<{ provider: LspWorkspace; prepare?: (policy: FixturePolicy<SignatureFault>) => LspPrepare }>;
type Session = { editor: TextEditor; controller?: SignatureController; enable(): void; disable(): void };
const labels = { "signature.request": "Show signature help", "signature.previous": "Previous signature",
    "signature.next": "Next signature", "signature.dismiss": "Dismiss signature help" } as const;
type Command = keyof typeof labels;
export type HostSignatureSnapshot = SignatureSnapshot & Readonly<{ visible: boolean; pending: boolean; connected: boolean; disconnected: boolean }>;
const idle: HostSignatureSnapshot = { status: "idle", visible: false, pending: false, connected: false, disconnected: false,
    message: "Use Ctrl/Cmd+Shift+Space for signature help.", anchor: null, signature: null, activeSignature: 0, signatureCount: 0 };

/** The panel follows the active editor. Each editor owns its requests and shortcuts. */
export class HostSignatureTools {
    private readonly cell = new HostCell(idle);
    readonly state = this.cell.observable;
    private readonly sessions = new Map<Session, () => void>();
    private active: Session | undefined;
    private disconnected = false;
    private disposed = false;
    readonly fixture = fixtureRequests<SignatureFault>("signature");
    private readonly stopProvider: () => void;
    private readonly canCapture: (id: DocumentId) => boolean;
    private readonly hover: HostHoverTools;
    private readonly options: SignatureHostOptions;
    private readonly reconnectProvider: (() => void) | undefined;
    constructor(canCapture: (id: DocumentId) => boolean, hover: HostHoverTools, options: SignatureHostOptions, reconnectProvider?: () => void) {
        this.canCapture = canCapture; this.hover = hover; this.options = options; this.reconnectProvider = reconnectProvider;
        this.stopProvider = options.provider.subscribe(() => {
            if (this.cell.get().connected !== this.connected()) queueMicrotask(() => { if (!this.disposed) this.publish(); });
        });
    }
    private connected() { return !this.disconnected && this.options.provider.getSnapshot().phase === "ready"; }
    private publish(message?: string) {
        const state = this.active?.controller?.getSnapshot() ?? idle;
        this.cell.set({ ...state, message: message ?? state.message, visible: !!state.anchor, pending: state.status === "pending",
            connected: this.connected(), disconnected: this.disconnected });
    }
    command(id: Command) {
        const session = this.active, state = session?.controller?.getSnapshot(), entry = session?.editor.commands.get(id);
        return { label: entry?.label ?? labels[id], disabled: !entry?.enabled,
            invoke: () => { if (session && this.active === session && (id === "signature.request" || session.controller?.getSnapshot() === state)) session.editor.commands.run(id); } };
    }
    readonly inspect = () => {
        if (this.active && !this.disconnected && this.canCapture(this.active.editor.view.documentId)) this.active.controller?.request();
    };
    readonly dismiss = () => { this.active?.controller?.cancel(); };
    readonly disconnect = () => { this.disconnected = true; for (const s of this.sessions.keys()) s.disable(); this.publish("Signature provider disconnected."); };
    readonly reconnect = () => { this.disconnected = false; for (const s of this.sessions.keys()) s.enable(); this.reconnectProvider?.(); this.publish(); };
    attach(id: string, editor: TextEditor): () => void {
        if (this.disposed) throw new Error("Signature panel is disposed.");
        const settings = { delay: 0 };
        const inspection = new CleanupScope();
        const hover = attachEditorLanguage(editor, this.options.provider, { ...disabledLanguageFeatures,
            hover: this.hover.controllerOptions(editor), prepare: (_, access) => this.hover.prepare(access, settings),
        });
        inspection.defer(hover.dispose);
        let release: (() => void) | undefined;
        const session: Session = { editor, enable: () => {
            if (release) return;
            const language = attachEditorLanguage(editor, this.options.provider, { ...disabledLanguageFeatures,
                prepare: (_, access) => this.options.prepare?.(this.fixture.take())(access),
                signature: { control: { overloadControls: false },
                    beforeRequest: () => { this.active = session; this.hover.dismiss(); } },
            });
            release = language.dispose;
            session.controller = language.signature;
            session.controller.subscribe(() => { if (this.active === session) this.publish(); });
        }, disable: () => { delete session.controller; release?.(); release = undefined; } };
        inspection.defer(session.disable);
        return attachPanelSession(this.sessions, session, signal => {
            inspection.defer(this.hover.bind(id, editor, hover.hover, settings));
            if (!this.disconnected) session.enable();
            onSourceFocus(editor, signal, () => { this.active = session; this.publish(); });
        }, () => {
            if (this.active === session) this.active = undefined;
            this.publish();
        }, inspection.dispose);
    }
    debug() {
        const state = this.cell.get();
        return { pending: state.pending,
            sessions: this.sessions.size, subscriptions: this.cell.count(), presentation: state, capture: state.anchor, disposed: this.disposed };
    }
    dispose() { if (!this.disposed) { this.disposed = true; this.stopProvider(); for (const detach of this.sessions.values()) detach(); } }
}
