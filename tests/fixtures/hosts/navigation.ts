import { isEditorIdle } from "../../../src/browser/index.ts";
import { disabledLanguageFeatures } from "../../helpers/language-options.ts";
import type { FixturePolicy } from "../language/fixture-requests.ts";
import { captureDestinationPanes, presentDocument, type NavigationHost } from "./language-host.ts";
import { onSourceFocus } from "./source-focus.ts";
import { attachPanelSession } from "./editor-attachment.ts";
import { createWorkingSource } from "./working-source.ts";
import type { DocumentId } from "../../../src/index.ts";
import { attachEditorLanguage } from "../../../src/browser/index.ts";
import type {
    NavigationController,
    NavigationSnapshot as ControllerSnapshot,
    NavigationPointerLink,
    TextEditor
} from "../../../src/browser/index.ts";
import type { LspPrepare, LspWorkspace } from "../../../src/protocol/index.ts";
import type { LspNavigationRequest } from "../../../src/protocol/lsp-navigation.ts";
import type { NavigationFault } from "../language/navigation.ts";
import { HostCell } from "../../../examples/shared/observable.ts";

type Kind = LspNavigationRequest["kind"];
export type NavigationHostOptions = Readonly<{
    provider: LspWorkspace;
    prepare: (kind: Kind, policy: FixturePolicy<NavigationFault>) => LspPrepare;
    linkAt?: (editor: TextEditor, offset: number) => NavigationPointerLink | undefined;
}>;
type Session = { id: string; editor: TextEditor; controller: NavigationController | undefined };
export type NavigationSnapshot = Readonly<{
    available: boolean;
    status: ControllerSnapshot["status"];
    message: string;
    canReturn: boolean;
}>;

export class HostNavigationTools {
    private readonly sessions = new Map<Session, () => void>();
    private active: Session | undefined;
    private companion: DocumentId | undefined;
    private requested = 0;
    private disposed = false;
    private readonly cell = new HostCell<NavigationSnapshot>({
        available: false,
        status: "idle",
        message: "",
        canReturn: false
    });
    readonly state = this.cell.observable;
    private readonly host: NavigationHost;
    private readonly options: NavigationHostOptions;
    private readonly stopHistory: () => void;
    constructor(host: NavigationHost, options: NavigationHostOptions) {
        this.host = host;
        this.options = options;
        this.stopHistory = host.history.subscribe(() => this.publish());
    }
    private available(session: Session): session is Session & { controller: NavigationController } {
        return (
            !!session.controller &&
            !this.disposed &&
            this.sessions.has(session) &&
            session.editor.workspace === this.host.workspace &&
            isEditorIdle(session.editor)
        );
    }
    private publish(patch: Partial<NavigationSnapshot> = {}) {
        this.cell.set({
            ...this.cell.get(),
            available: !!this.active && this.available(this.active),
            status: this.active?.controller?.getSnapshot().status ?? "idle",
            canReturn: this.host.history.getSnapshot() > 0,
            ...patch
        });
    }
    attach(id: string, editor: TextEditor) {
        if (this.disposed) throw new Error("Navigation panel is disposed.");
        const { workspace } = this.host;
        const session: Session = { id, editor, controller: undefined };
        let targets = new Map<DocumentId, Session>();
        const attachment =
            editor.document().language &&
            attachEditorLanguage(editor, this.options.provider, {
                ...disabledLanguageFeatures,
                documents: () => workspace.getSnapshot().documents.filter((doc) => doc.language !== null),
                prepare: (method, scope) =>
                    this.options.prepare(method === "textDocument/references" ? "references" : "definition", {
                        delay: 0
                    })(scope),
                navigation: {
                    linkAt: (offset) => this.options.linkAt?.(editor, offset),
                    history: {
                        capture: (pane, offset) => {
                            if (!this.available(session) || !this.host.canCapture(pane.view.documentId)) return;
                            const origin = this.host.history.capture(pane, offset);
                            if (!origin) return;
                            const mayFocus = this.host.claimNavigationFocus();
                            targets = captureDestinationPanes(
                                session,
                                this.sessions.keys(),
                                new Set(workspace.getSnapshot().documents.map((doc) => doc.documentId))
                            );
                            this.requested++;
                            this.publish({ message: "" });
                            return { ...origin, visit: (open) => mayFocus() && origin.visit(open) };
                        }
                    },
                    openDocument: (at) => {
                        const id = at.document.documentId,
                            captured = targets.get(id);
                        return this.host.canCapture(id) && (!captured || this.available(captured))
                            ? presentDocument(this.host, id, captured ? [captured] : [])
                            : undefined;
                    },
                    control: true
                }
            });
        session.controller = attachment?.navigation;
        return attachPanelSession(
            this.sessions,
            session,
            (signal, register) => {
                onSourceFocus(editor, signal, () => {
                    this.active = session;
                    this.publish();
                });
                const apple = /Mac|iPhone|iPad|iPod/.test(editor.element.ownerDocument.defaultView!.navigator.platform);
                register(
                    {
                        id: "navigation.back",
                        label: "Back to previous location",
                        enabled: () => this.host.history.getSnapshot() > 0,
                        run: this.returnToOrigin
                    },
                    { keys: apple ? [] : ["Alt+ArrowLeft"] }
                );
                const stop = session.controller?.subscribe(() => {
                    if (this.active === session) this.publish();
                });
                if (stop) signal.addEventListener("abort", stop, { once: true });
            },
            () => {
                if (this.active === session) this.active = undefined;
                this.publish();
            },
            attachment?.dispose
        );
    }
    private request(kind: Kind) {
        const session = this.active;
        if (!session || !this.available(session)) return;
        session.editor.focus();
        void session.controller.request({ kind });
    }
    readonly findDefinition = () => this.request("definition");
    readonly findReferences = () => this.request("references");
    private cancel = () => this.active?.controller?.cancel();
    readonly returnToOrigin = () => {
        this.host.claimNavigationFocus();
        const result = this.host.back(this.active?.editor, this.sessions.keys());
        if (result.status !== "done")
            this.publish({
                message:
                    result.status === "refused" && result.reason === "busy"
                        ? "Finish pending input."
                        : "No origin is open."
            });
    };
    readonly addCompanion = (): void => {
        if (this.disposed) return;
        this.cancel();
        this.companion ??= createWorkingSource(this.host.workspace, "navigation-companion", "Navigation companion", {
            text: "const catalogue = 1;\r\ncatalogue;\r\n"
        }).documentId;
        this.publish({
            message: "Navigation companion added. Find catalogue from a source view to open its captured definition."
        });
    };
    releaseCompanion(): boolean {
        if (!this.companion) return false;
        this.cancel();
        try {
            this.host.workspace.release(this.companion);
            this.companion = undefined;
            this.publish();
            return true;
        } catch {
            return false;
        }
    }
    debug() {
        return {
            requested: this.requested,
            pending: this.state.getSnapshot().status === "pending",
            sessions: [...this.sessions.keys()].map((s) => ({ id: s.id, documentId: s.editor.view.documentId })),
            subscriptions: this.cell.count(),
            companion: this.companion ?? null,
            disposed: this.disposed
        };
    }
    dispose() {
        this.disposed = true;
        this.stopHistory();
        for (const detach of this.sessions.values()) detach();
    }
}
