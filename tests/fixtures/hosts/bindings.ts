import type { HostPane } from "./layout.ts";
import { registerCommandPalette } from "./command-palette.ts";
import { focusSource, onSourceFocus } from "./source-focus.ts";
import { isEditorIdle, editRefusedEvent, mountTextEditor, mountTextComparison } from "../../../src/browser/index.ts";
import { inputConflictEvent } from "../../../src/browser/input-events.ts";
import type { ComparisonViewState, TextEditor, TextComparison, ViewState } from "../../../src/browser/index.ts";
import type { DocumentId, DocumentView, Selection, Observable } from "../../../src/index.ts";
import type { HostController } from "./controller.ts";
import { EditingPresentation } from "../language/presentation.ts";
import { comparisonSettled, editorSettled } from "../readiness.ts";
import { CleanupScope } from "../../../examples/shared/cleanup-scope.ts";
import { linePrompt } from "../../../examples/shared/line-prompt.ts";
import { HostLanguageTools } from "./language.ts";
import { createNavigationHost } from "./language-host.ts";
import { hostLspFactories } from "../protocol/editor-provider.ts";
import type { LspWorkspace, LspWorkspaceScope } from "../../../src/protocol/index.ts";
import { HostHoverTools } from "./hover.ts";
import { HostTablePaste } from "../../../examples/shared/table-paste.ts";
import { HostDomainTools } from "./domain.ts";
import { HostNavigationTools } from "./navigation.ts";
import { HostProjectTools } from "./project.ts";
import { HostDocumentColors } from "./document-colors.ts";
import { HostDocumentLinks } from "./document-links.ts";
import { HostActionsTools } from "./code-actions.ts";
import { HostRenameTools } from "./rename.ts";
import { HostSignatureTools } from "./signature.ts";

type ViewTool = Readonly<{ attach(id: string, editor: TextEditor, presentation: EditingPresentation): () => void }>;

/** Stable refs own editor descendants; the controller and resource IDs survive every detach. */
export class ViewBindings {
    private readonly controller: HostController;
    private commandSource: TextEditor | undefined;
    private readonly stopInputCapture: () => void;
    private readonly stopDocumentCleanup: () => void;
    private readonly mounted = new Map<
        string,
        { editor: TextEditor; documentId: DocumentId; target: HostPane; dispose: () => void }
    >();
    private readonly lspOwner: LspWorkspace | undefined;
    readonly projectScope: LspWorkspaceScope;
    private readonly states = new Map<string, Map<DocumentId, ViewState>>();
    private readonly selections = new Map<string, Map<DocumentId, DocumentView>>();
    private mounts = 0;
    private destroys = 0;
    private review: TextComparison | undefined;
    readonly language: HostLanguageTools;
    readonly hover: HostHoverTools;
    readonly tablePaste: HostTablePaste;
    readonly domain: HostDomainTools;
    readonly navigation: HostNavigationTools;
    private readonly locationHistory: ReturnType<typeof createNavigationHost>["history"];
    readonly project: HostProjectTools;
    readonly signature: HostSignatureTools;
    readonly rename: HostRenameTools;
    readonly actions: HostActionsTools;
    readonly links: HostDocumentLinks;
    readonly colors: HostDocumentColors;
    private readonly tools: readonly ViewTool[];
    private reviewScope: CleanupScope | undefined;
    private reviewState: ComparisonViewState | undefined;
    private referenceSerial = 0;
    private referenceGeneration = -1;
    readonly primary: (host: HTMLDivElement | null) => void;
    readonly secondary: (host: HTMLDivElement | null) => void;
    readonly comparison = (host: HTMLDivElement | null): void => {
        if (this.review) {
            this.reviewState = this.review.captureView();
            if (this.reviewState?.working)
                this.retainState("comparison", this.review.panes.working.view.documentId, this.reviewState.working);
        }
        const previous = this.reviewScope;
        this.reviewScope = undefined;
        previous?.dispose();
        if (!host) return;
        const scope = new CleanupScope();
        try {
            // Destruction can emit recovery for unfinished input. Keep these listeners
            // alive until the editor has released that input, including during rollback.
            const listeners = new AbortController();
            scope.defer(() => listeners.abort());
            const publication = this.controller.comparisonReference.getSnapshot(),
                baseline = publication.baseline;
            this.referenceGeneration = publication.generation;
            const view = this.retainedView("comparison", this.controller.source.documentId);
            const presentation = new EditingPresentation(),
                referencePresentation = new EditingPresentation();
            const review = mountTextComparison(
                host,
                this.controller.workspace,
                { working: view, baseline },
                { ariaLabel: "Source review", requestLine: linePrompt(host.ownerDocument) }
            );
            this.review = review;
            scope.defer(() => {
                if (this.review === review) this.review = undefined;
                review.dispose();
            });
            const status = host.ownerDocument.createElement("output");
            status.setAttribute("aria-label", "Reference operation status");
            host.append(status);
            scope.defer(() => status.remove());
            host.addEventListener(
                editRefusedEvent,
                (event) => {
                    status.textContent =
                        event.target === review.panes.baseline.element
                            ? "The comparison reference is read-only."
                            : "This source is read-only.";
                },
                { signal: listeners.signal }
            );
            const pane = this.controller.panes.primary,
                target = pane.getSnapshot();
            scope.defer(
                pane.subscribe(() => {
                    if (pane.getSnapshot() !== target && this.review === review) this.comparison(null);
                })
            );
            this.attachTools(scope, "comparison", review.panes.working, presentation);
            scope.defer(() => referencePresentation.clear());
            const reference = review.panes.baseline;
            reference.decorations.addProvider({ order: 0, provide: referencePresentation.decorate });
            scope.defer(
                this.language.attachReference(
                    "reference",
                    reference,
                    referencePresentation,
                    () => review.controller.getSnapshot().baseline
                )
            );
            const state = this.states.get("comparison")?.get(view.documentId);
            if (review.restoreView(this.reviewState).status !== "done" && state) {
                review.panes.working.restoreView(state);
            }
            const documentId = review.panes.working.view.documentId;
            review.panes.working.element.addEventListener(
                inputConflictEvent,
                (event) => this.controller.captureInputConflict(documentId, (event as CustomEvent<unknown>).detail),
                { signal: listeners.signal }
            );
            this.registerPaneCommands(review.panes.working, pane, scope);
            this.registerPaneCommands(reference, pane, scope);
            scope.defer(this.controller.comparisonReference.subscribe(() => this.updateReference()));
            this.reviewScope = scope;
        } catch (error) {
            scope.rollback(error);
        }
    };
    readonly openCommands = (): void => {
        (this.commandSource ?? this.mounted.get("primary")?.editor)?.commands.run("host.commands");
    };
    private registerPaneCommands(editor: TextEditor, pane: Observable<HostPane>, scope: CleanupScope): void {
        const target = pane.getSnapshot();
        const events = new AbortController();
        onSourceFocus(editor, events.signal, () => {
            this.commandSource = editor;
        });
        scope.defer(() => {
            events.abort();
            if (this.commandSource === editor) this.commandSource = undefined;
        });
        scope.defer(registerCommandPalette(editor));
        scope.defer(
            editor.commands.register(
                {
                    id: "source.save",
                    label: "Save source",
                    enabled: () =>
                        pane.getSnapshot() === target && target.documentId === this.controller.source.documentId,
                    run: () => this.controller.save()
                },
                { keys: ["Mod+s"], shared: true }
            )
        );
    }
    readonly useWorkingBaseline = (): void => {
        if (!this.review) return;
        const working = this.controller.workspace.document(this.review.controller.view.documentId);
        this.controller.retainComparisonReference({
            text: working.buffer,
            version: "working-" + ++this.referenceSerial
        });
    };
    readonly useSavedBaseline = (): void => {
        if (this.review) this.controller.retainComparisonReference(this.controller.savedComparisonReference());
    };
    referenceRange(from: number, to: number): string | undefined {
        return this.review?.controller.getSnapshot().baseline?.text.slice(from, to);
    }
    onSourceRender(id: "primary" | "secondary" | "comparison", listener: () => void): () => void {
        const editor = id === "comparison" ? this.review?.panes.working : this.mounted.get(id)?.editor;
        if (!editor) throw new Error("Source viewport is not mounted.");
        return editor.viewport.onRender(listener);
    }
    selectSource(id: "primary" | "secondary", revision: number, selection: Selection): boolean {
        return this.mounted.get(id)?.editor.view.setSelection({ expectedRevision: revision, selection }) ?? false;
    }
    selectSourceSet(
        id: "primary" | "secondary" | "comparison",
        revision: number,
        ranges: readonly Selection[],
        primary = 0
    ): boolean {
        const view = id === "comparison" ? this.review?.panes.working.view : this.mounted.get(id)?.editor.view;
        return view?.setSelections({ expectedRevision: revision, ranges, primary }) ?? false;
    }
    configureSource(
        id: "primary" | "secondary" | "comparison",
        configuration: import("../../../src/browser/index.ts").LanguageConfiguration
    ): boolean {
        const editor = id === "comparison" ? this.review?.panes.working : this.mounted.get(id)?.editor;
        return editor?.configure({ language: configuration }).status === "done";
    }
    constructor(controller: HostController) {
        this.controller = controller;
        this.tablePaste = new HostTablePaste();
        const canCapture = (documentId: DocumentId) =>
            !this.tablePaste.hasPendingInput(documentId) &&
            (this.review?.panes.working.view.documentId !== documentId || isEditorIdle(this.review.panes.working)) &&
            [...this.mounted.values()].every((value) => value.documentId !== documentId || isEditorIdle(value.editor));
        this.domain = new HostDomainTools(controller.workspace, canCapture);
        const lsp = hostLspFactories(controller.workspace);
        this.lspOwner = lsp.owner;
        // Project documents and fixture commands outlive individual panes.
        this.projectScope = lsp.owner.createScope();
        this.projectScope.setDocuments(
            controller.workspace.getSnapshot().documents.filter((doc) => doc.language !== null)
        );
        const reconnectProvider = () => {
            void lsp.owner.reconnect().then((result) => {
                if (result.status === "failed") controller.reportError(result.error);
            });
        };
        this.language = new HostLanguageTools(controller.workspace, { providerFactory: lsp.provider });
        this.hover = new HostHoverTools({ ...lsp.hover, canCapture });
        const present = (document: DocumentId) => this.presentNavigationDocument(document);
        const languageHost = createNavigationHost({
            workspace: controller.workspace,
            canCapture,
            present,
            reconnect: reconnectProvider,
            restorePane: (view) =>
                this.selections.get("secondary")?.get(view.documentId) === view ? present(view.documentId) : undefined
        });
        this.locationHistory = languageHost.history;
        this.links = new HostDocumentLinks(languageHost, lsp.links);
        this.navigation = new HostNavigationTools(languageHost, {
            ...lsp.navigation,
            linkAt: (editor, offset) => this.links.linkAt(editor, offset)
        });
        this.project = new HostProjectTools(languageHost, lsp.project, lsp.owner);
        this.colors = new HostDocumentColors(languageHost, lsp.colors);
        this.actions = new HostActionsTools(languageHost, lsp.actions, this.project);
        this.rename = new HostRenameTools(languageHost, lsp.owner);
        this.signature = new HostSignatureTools(canCapture, this.hover, lsp.signature);
        this.tools = [
            this.language,
            this.signature,
            this.domain,
            this.navigation,
            this.project,
            this.rename,
            this.actions,
            this.links,
            this.colors
        ];
        this.stopInputCapture = controller.registerInputCaptureGuard(
            () =>
                !this.tablePaste.hasPendingInput(controller.source.documentId) &&
                this.review?.panes.working.activity().input !== "host-insertion" &&
                ![...this.mounted.values()].some((value) => value.editor.activity().input === "host-insertion")
        );
        this.stopDocumentCleanup = controller.registerDetachedDocumentCleanup((documentId) => {
            if (
                [...this.mounted.values()].some((value) => value.documentId === documentId) ||
                this.review?.panes.working.view.documentId === documentId
            )
                return;
            for (const selections of this.selections.values()) {
                selections.get(documentId)?.dispose();
                selections.delete(documentId);
            }
            for (const states of this.states.values()) states.delete(documentId);
        });
        this.primary = this.ref("primary", "Primary source");
        this.secondary = this.ref("secondary", "Secondary source");
    }
    private updateReference(): void {
        const review = this.review,
            current = review?.controller.getSnapshot().baseline;
        if (!review || !current) return;
        const publication = this.controller.comparisonReference.getSnapshot(),
            next = publication.baseline;
        if (
            current.text === next.text &&
            current.version === next.version &&
            this.referenceGeneration === publication.generation
        )
            return;
        try {
            if (review.controller.replaceBaseline(next)) {
                this.reviewState = undefined;
                this.referenceGeneration = publication.generation;
            }
        } catch (error) {
            this.controller.reportError(error);
        }
    }
    private retainedView(id: string, documentId: DocumentId): DocumentView {
        const selections = this.selections.get(id) ?? new Map<DocumentId, DocumentView>();
        let view = selections.get(documentId);
        if (!view) {
            view = this.controller.workspace.createDocumentView(documentId);
            selections.set(documentId, view);
            this.selections.set(id, selections);
        }
        return view;
    }
    private retainState(id: string, documentId: DocumentId, state: ViewState): void {
        const states = this.states.get(id) ?? new Map<DocumentId, ViewState>();
        states.set(documentId, state);
        this.states.set(id, states);
    }
    private presentNavigationDocument(documentId: DocumentId): TextEditor | undefined {
        const mounted = this.mounted.get("secondary");
        if (!mounted) return;
        const { editor, target } = mounted;
        const host = editor.element.closest<HTMLDivElement>(".editor-host");
        if (!host?.isConnected || !isEditorIdle(editor) || this.tablePaste.hasPendingInput(editor.view.documentId))
            return;
        const { workspace } = editor;
        if (
            this.controller.panes.secondary.getSnapshot() !== target ||
            !workspace.ownsDocumentView(editor.view) ||
            !workspace.observeDocument(documentId).getSnapshot()
        )
            return;
        if (editor.view.documentId === documentId) return editor;
        // Explicit host lifecycle: replace this captured pane synchronously; React owns only its stable ref.
        this.detach("secondary");
        this.controller.setSecondary(documentId);
        this.secondary(host);
        return this.mounted.get("secondary")?.editor;
    }
    private ref(id: "primary" | "secondary", ariaLabel: string): (host: HTMLDivElement | null) => void {
        return (host) => {
            this.detach(id);
            if (host === null) return;
            const workspace = this.controller.workspace,
                pane = this.controller.panes[id];
            const target = pane.getSnapshot(),
                documentId = target.documentId;
            if (!documentId) throw new Error("Text view requires a document.");
            const view = this.retainedView(id, documentId);
            const scope = new CleanupScope();
            try {
                const listeners = new AbortController();
                scope.defer(() => listeners.abort());
                const presentation = new EditingPresentation();
                const editor = mountTextEditor(host, workspace, view, {
                    ariaLabel,
                    requestLine: linePrompt(host.ownerDocument)
                });
                scope.defer(editor.dispose);
                this.attachTools(scope, id, editor, presentation);
                const original = this.controller.source.documentId;
                if (id === "secondary" && documentId !== original) {
                    const bar = host.ownerDocument.createElement("div"),
                        title = host.ownerDocument.createElement("strong");
                    const back = host.ownerDocument.createElement("button"),
                        note = host.ownerDocument.createElement("span");
                    bar.className = "host-file-heading";
                    title.textContent = workspace.document(documentId).title;
                    back.type = "button";
                    back.textContent = "Show original source";
                    bar.append(title, back, note);
                    host.prepend(bar);
                    scope.defer(() => bar.remove());
                    back.addEventListener(
                        "click",
                        () => {
                            if (this.mounted.get(id)?.editor !== editor) return;
                            const restored = this.presentNavigationDocument(original);
                            if (restored) focusSource(restored);
                            else note.textContent = "Finish the current edit to switch files.";
                        },
                        { signal: listeners.signal }
                    );
                }
                const feedback = host.ownerDocument.createElement("output");
                feedback.className = "host-edit-feedback";
                feedback.setAttribute("aria-label", ariaLabel + " edit feedback");
                host.append(feedback);
                scope.defer(() => feedback.remove());
                editor.element.addEventListener(
                    editRefusedEvent,
                    () => {
                        feedback.textContent = "This source is read-only.";
                    },
                    { signal: listeners.signal }
                );
                editor.element.addEventListener(
                    "focusout",
                    () => {
                        feedback.textContent = "";
                    },
                    { signal: listeners.signal }
                );
                editor.element.addEventListener(
                    inputConflictEvent,
                    (event) => this.controller.captureInputConflict(documentId, (event as CustomEvent<unknown>).detail),
                    { signal: listeners.signal }
                );
                this.registerPaneCommands(editor, pane, scope);
                scope.defer(
                    pane.subscribe(() => {
                        if (pane.getSnapshot() !== target && this.mounted.get(id)?.editor === editor) this.detach(id);
                    })
                );
                const state = this.states.get(id)?.get(documentId);
                if (state) editor.restoreView(state);
                this.mounted.set(id, { editor, documentId, target, dispose: scope.dispose });
                this.mounts++;
            } catch (error) {
                scope.rollback(error);
            }
        };
    }
    private attachTools(scope: CleanupScope, id: string, editor: TextEditor, presentation: EditingPresentation): void {
        editor.decorations.addProvider({ order: 0, provide: presentation.decorate });
        scope.defer(this.tablePaste.attach(id, editor));
        for (const tool of this.tools) scope.defer(tool.attach(id, editor, presentation));
    }
    private detach(id: string): void {
        const mounted = this.mounted.get(id);
        if (!mounted) return;
        this.retainState(id, mounted.documentId, mounted.editor.captureView());
        try {
            mounted.dispose();
        } finally {
            this.mounted.delete(id);
            this.destroys++;
            // The language binding releases its document lease after observer delivery.
            queueMicrotask(() => this.controller.collectLoadedDocument());
        }
    }
    unmount(): void {
        for (const id of [...this.mounted.keys()]) this.detach(id);
    }
    dispose(): void {
        this.stopInputCapture();
        this.stopDocumentCleanup();
        this.comparison(null);
        this.unmount();
        this.colors.dispose();
        this.links.dispose();
        this.actions.dispose();
        this.rename.dispose();
        this.signature.dispose();
        this.project.dispose();
        this.navigation.dispose();
        this.domain.dispose();
        for (const selections of this.selections.values()) for (const view of selections.values()) view.dispose();
        this.selections.clear();
        this.states.clear();
        this.reviewState = undefined;
        this.language.dispose();
        this.locationHistory.dispose();
        this.lspOwner?.dispose();
        this.controller.collectLoadedDocument();
    }
    settled(): boolean {
        for (const { editor } of this.mounted.values()) if (!editorSettled(editor)) return false;
        return !this.review || comparisonSettled(this.review);
    }
    debug() {
        const comparison = this.review?.controller.getSnapshot();
        return {
            lsp: this.lspOwner?.metrics() ?? null,
            mounts: this.mounts,
            destroys: this.destroys,
            activeViews: this.mounted.size,
            language: this.language.debug(),
            tablePaste: this.tablePaste.debug(),
            domain: this.domain.debug(),
            navigation: this.navigation.debug(),
            project: this.project.debug(),
            rename: this.rename.debug(),
            actions: this.actions.debug(),
            links: this.links.debug(),
            colors: this.colors.debug(),
            signature: this.signature.debug(),
            comparison: comparison
                ? {
                      status: comparison.status,
                      generation: comparison.generation,
                      workingRevision: comparison.working?.revision,
                      referenceIsWorkingBuffer:
                          comparison.baseline !== null && comparison.baseline.text === comparison.working?.buffer,
                      progress: comparison.progress && {
                          work: comparison.progress.work,
                          readUnits: comparison.progress.readUnits,
                          lineEdits: comparison.progress.lineEdits
                      },
                      viewId: this.review!.panes.working.view.id,
                      foldGeneration: this.review!.panes.working.view.folding.getSnapshot().generation,
                      selection: this.review!.panes.working.view.getSnapshot().selection,
                      selectionSet: this.review!.panes.working.view.getSnapshot().selectionSet,
                      baseline: comparison.baseline && {
                          version: comparison.baseline.version,
                          epoch: comparison.baseline.epoch,
                          length: comparison.baseline.text.length
                      },
                      hunks: comparison.hunks.length,
                      work: this.review!.metrics(),
                      input: this.review!.panes.working.metrics(),
                      referenceInput: this.review!.panes.baseline.metrics(),
                      workingViewport: this.review!.panes.working.viewport.metrics(),
                      referenceViewport: this.review!.panes.baseline.viewport.metrics()
                  }
                : null,
            views: [...this.mounted].map(([id, { editor, documentId }]) => ({
                id,
                documentId,
                viewId: editor.view.id,
                foldGeneration: editor.view.folding.getSnapshot().generation,
                selection: editor.view.getSnapshot().selection,
                selectionSet: editor.view.getSnapshot().selectionSet,
                focused: editor.getSnapshot().focused,
                metrics: { ...editor.metrics(), viewport: editor.viewport.metrics() }
            }))
        };
    }
}
