import { createWorkingSource } from "./working-source.ts";
import { HostCell } from "../../../examples/shared/observable.ts";
import { Workspace } from "../../../src/index.ts";
import type { ComparisonBaseline, DocumentId, TextEdit } from "../../../src/index.ts";
import { HostSourceReview, type SaveConflict } from "./source-review.ts";
import { HostLayout } from "./layout.ts";
import { HostLoadedSource } from "./loaded-source.ts";
import { ConfigurationSave } from "./configuration.ts";
import { HostFixtureServices, SourceSaveFailure } from "./fixture-services.ts";
import { runWithResources, type RunSettings } from "./run-command.ts";
import type { ServiceActivity, SubmittedRun } from "./fixture-services.ts";

export type { Connection } from "./fixture-services.ts";
type RecoveredInput = Readonly<{
    documentId: DocumentId;
    expectedRevision: number;
    reason: string;
    contextFrom: number;
    attemptedText: string;
    attemptedEdit: TextEdit | null;
}>;
export type { SaveConflict } from "./source-review.ts";
export type { Layout } from "./layout.ts";
export type Activity = ServiceActivity &
    Readonly<{
        pendingRuns: number;
        completedRuns: number;
        background: number;
        errors: number;
        lastSavedRevision: number | null;
        lastRun: Readonly<{ sourceRevision: number; configurationRevision: number; mode: string }> | null;
        ordering: readonly string[];
    }>;

/** Persistent composition root shared by plain and React hosts; no DOM and no mirrored text cell. */
export class HostController {
    readonly workspace = new Workspace({ onListenerError: (error) => this.reportError(error) });
    readonly source = createWorkingSource(this.workspace, "source", "Primary source", {
        text: "start",
        serverVersion: "v0"
    });
    readonly configurationSave = new ConfigurationSave((error) => this.reportError(error));
    readonly connection = this.configurationSave.values;
    private readonly presentation = new HostLayout(this.workspace, this.source, this.connection);
    readonly panes = this.presentation.panes;
    private readonly activityCell = new HostCell<Activity>({
        writes: 0,
        pendingRuns: 0,
        completedRuns: 0,
        background: 0,
        errors: 0,
        lastSavedRevision: null,
        lastRun: null,
        ordering: Object.freeze([])
    });
    private readonly settingsCell = new HostCell<RunSettings>({ mode: "preview" });
    readonly layout = this.presentation.state;
    readonly activity = this.activityCell.observable;
    readonly settings = this.settingsCell.observable;
    private readonly services = new HostFixtureServices(
        this.workspace.document(this.source.documentId).buffer,
        (activity) => this.updateActivity(activity)
    );
    private readonly recoveryCell = new HostCell<Readonly<{ visible: boolean; items: readonly RecoveredInput[] }>>({
        visible: false,
        items: []
    });
    readonly recovery = this.recoveryCell.observable;
    private readonly sourceReview = new HostSourceReview(this.workspace, this.source, {
        inputReady: () => this.sourceInputReady(),
        presentation: this.panes.primary,
        present: () => this.openReview(),
        server: () => this.services.server,
        save: (submission) => {
            const modal = this.layout.getSnapshot().modal;
            if (modal.kind === "error" && modal.source === "source-save") this.presentation.clearError();
            return this.services.save(submission);
        },
        track: (task) => {
            void this.track(task);
        },
        saved: (revision) => this.updateActivity({ lastSavedRevision: revision }),
        reportError: (error) => this.reportError(error)
    });
    readonly comparisonReference = this.sourceReview.comparisonReference;
    readonly saveConflict = this.sourceReview.saveConflict;
    readonly saveConflictPresentation = this.sourceReview.saveConflictPresentation;
    readonly variants = this.sourceReview.variants;
    private proposal:
        | Readonly<{
              documentId: DocumentId;
              revision: number;
              original: ComparisonBaseline;
              preview: ComparisonBaseline;
          }>
        | undefined;
    private readonly operations = new Set<Promise<unknown>>();
    private disposal: Promise<void> | undefined;
    private proposalTransactionMs = 0;
    private readonly loadedSlot = new HostLoadedSource(this.workspace, this.presentation);
    private timer: ReturnType<typeof setInterval> | undefined;
    private disposed = false;
    private reportedError: unknown;
    /** Original thrown value, including its cause/stack, for host diagnostics. Never frozen into UI state. */
    get lastError(): unknown {
        return this.reportedError;
    }
    private readonly inputCaptureGuards = new Set<() => boolean>();
    registerInputCaptureGuard(ready: () => boolean): () => void {
        if (this.disposed) return () => {};
        this.inputCaptureGuards.add(ready);
        return () => {
            this.inputCaptureGuards.delete(ready);
        };
    }
    registerDetachedDocumentCleanup(cleanup: (documentId: DocumentId) => void): () => void {
        return this.disposed ? () => {} : this.loadedSlot.registerDetachedCleanup(cleanup);
    }
    collectLoadedDocument(): void {
        if (!this.disposed) this.loadedSlot.collect();
    }
    private sourceInputReady(): boolean {
        if ([...this.inputCaptureGuards].every((ready) => ready())) return true;
        this.presentation.error("Wait for pending typing to finish, then try the source command again.");
        return false;
    }
    setSecondary(documentId: DocumentId | null): void {
        this.presentation.setSecondary(documentId);
    }
    readonly openReview = (): void =>
        this.safe(() => {
            this.presentation.navigate("review");
        });
    readonly closeReview = (): void =>
        this.safe(() => {
            this.proposal = undefined;
            this.sourceReview.dismiss();
            this.presentation.navigate("workspace");
        });
    savedComparisonReference(): ComparisonBaseline {
        return this.sourceReview.savedComparisonReference();
    }
    retainComparisonReference(baseline: ComparisonBaseline): void {
        this.sourceReview.retainComparisonReference(baseline);
    }

    private updateActivity(patch: Partial<Activity>): void {
        this.activityCell.set({ ...this.activityCell.get(), ...patch });
    }
    readonly reportError = (error: unknown): void => {
        if (this.disposed) return;
        this.reportedError = error;
        this.updateActivity({ errors: this.activityCell.get().errors + 1 });
        if (error instanceof SourceSaveFailure)
            this.presentation.error(
                "Source save failed. Your edits are intact. Use Save source to retry.",
                "source-save"
            );
        else this.presentation.error("The host operation failed. Your document is retained.");
    };
    private track<T>(pending: Promise<T>): Promise<T> {
        this.operations.add(pending);
        void pending.then(
            () => this.operations.delete(pending),
            () => this.operations.delete(pending)
        );
        return pending;
    }
    private safe(action: () => void): void {
        if (this.disposed) return;
        try {
            action();
        } catch (error) {
            this.reportError(error);
        }
    }
    captureInputConflict(documentId: DocumentId, value: unknown): void {
        if (this.disposed || !value || typeof value !== "object") return;
        const detail = value as Record<string, unknown>;
        if (
            detail.documentId !== documentId ||
            !Number.isSafeInteger(detail.expectedRevision) ||
            (detail.expectedRevision as number) < 0 ||
            typeof detail.reason !== "string" ||
            typeof detail.attemptedText !== "string"
        )
            return;
        let attemptedEdit: TextEdit | null = null;
        if (detail.attemptedEdit !== undefined) {
            if (!detail.attemptedEdit || typeof detail.attemptedEdit !== "object") return;
            const edit = detail.attemptedEdit as Record<string, unknown>;
            if (
                !Number.isSafeInteger(edit.from) ||
                !Number.isSafeInteger(edit.to) ||
                (edit.from as number) < 0 ||
                (edit.to as number) < (edit.from as number) ||
                typeof edit.insert !== "string"
            )
                return;
            attemptedEdit = { from: edit.from as number, to: edit.to as number, insert: edit.insert };
        }
        const contextFrom = detail.contextFrom === undefined ? 0 : detail.contextFrom;
        if (!Number.isSafeInteger(contextFrom) || (contextFrom as number) < 0) return;
        const previous = this.recoveryCell.get();
        this.recoveryCell.set({
            ...previous,
            items: [
                ...previous.items,
                {
                    documentId,
                    expectedRevision: detail.expectedRevision as number,
                    reason: detail.reason,
                    contextFrom: contextFrom as number,
                    attemptedText: detail.attemptedText,
                    attemptedEdit
                }
            ]
        });
    }
    readonly inspectRecovery = (): void => {
        this.recoveryCell.set({ ...this.recoveryCell.get(), visible: true });
    };
    readonly discardRecovery = (): void => {
        this.recoveryCell.set({ visible: false, items: [] });
    };
    recoveryText(): string | null {
        return this.recoveryCell.get().items.at(-1)?.attemptedText ?? null;
    }
    readonly previewProposal = (): void => this.previewProposalText("agent proposal");
    readonly previewProposalText = (text: string): void =>
        this.safe(() => {
            if (!this.sourceInputReady()) return;
            const doc = this.workspace.document(this.source.documentId);
            const preview = { text, version: `proposal-for-r${doc.revision}` };
            this.proposal = {
                documentId: doc.documentId,
                revision: doc.revision,
                original: { text: doc.buffer, version: `source-r${doc.revision}` },
                preview
            };
            this.sourceReview.showComparison(preview);
        });
    readonly applyProposal = (): void =>
        this.safe(() => {
            const proposal = this.proposal;
            if (!proposal || !this.sourceInputReady()) return;
            if (this.comparisonReference.getSnapshot().baseline.text !== proposal.preview.text) {
                this.proposal = undefined;
                this.presentation.error("The comparison changed. Preview the proposal again.");
                return;
            }
            const start = performance.now();
            const result = this.workspace.replaceText(proposal.documentId, proposal.preview.text, {
                expectedRevision: proposal.revision,
                origin: "agent",
                history: "record",
                kind: "proposal"
            });
            this.proposalTransactionMs = performance.now() - start;
            this.proposal = undefined;
            if (result.status !== "done")
                throw new Error("Source changed or became unavailable. Review the proposal again.");
            this.sourceReview.showComparison(proposal.original);
        });
    readonly save = (): void => this.safe(this.sourceReview.save);
    /** Synthetic external writer; never updates the local document or its known saved version. */
    externalWrite(text: string): void {
        if (this.disposed) return;
        this.services.externalWrite(text);
        this.variants.refreshCatalog();
    }
    readonly simulateExternalWrite = (): void => {
        this.externalWrite("external source\r\n");
    };
    readonly reviewSaveConflict = (expected: SaveConflict | null = this.saveConflict.getSnapshot()): void =>
        this.safe(() => this.sourceReview.reviewSaveConflict(expected));
    readonly finishConflictReview = (expected: SaveConflict | null = this.saveConflict.getSnapshot()): boolean =>
        this.sourceReview.finishConflictReview(expected);
    canSaveReviewedSource(): boolean {
        return this.sourceReview.canSaveReviewedSource();
    }
    readonly saveReviewedSource = (expected: SaveConflict | null = this.saveConflict.getSnapshot()): void =>
        this.safe(() => this.sourceReview.saveReviewedSource(expected));
    readonly finishSave = (): void => {
        this.services.finishSave();
    };
    readonly failSave = (): void => {
        this.services.failSave();
    };
    private async submitRun<R>(submit: (input: SubmittedRun) => Promise<R>): Promise<R> {
        return runWithResources(this.workspace, this.source, this.configurationSave, this.settingsCell.get(), submit);
    }
    readonly run = async (): Promise<void> => {
        if (this.disposed || !this.sourceInputReady()) return;
        const validation = this.configurationSave.validation();
        if (validation) {
            this.reportError(new Error(validation));
            return;
        }
        let started = false;
        await this.track(
            this.submitRun((submission) => {
                const pending = this.services.run(submission);
                started = true;
                this.updateActivity({
                    pendingRuns: this.activityCell.get().pendingRuns + 1,
                    lastRun: Object.freeze({
                        sourceRevision: submission.source.revision,
                        configurationRevision: submission.configuration.revision,
                        mode: submission.settings.mode
                    })
                });
                return pending;
            })
                .then(() => {
                    if (!this.disposed)
                        this.updateActivity({
                            completedRuns: this.activityCell.get().completedRuns + 1,
                            pendingRuns: this.activityCell.get().pendingRuns - 1
                        });
                })
                .catch((error) => {
                    if (!this.disposed && started)
                        this.updateActivity({ pendingRuns: this.activityCell.get().pendingRuns - 1 });
                    this.reportError(error);
                })
        );
    };
    readonly finishRun = (): void => {
        this.services.finishRun();
    };
    readonly failRun = (): void => {
        this.services.failRun();
    };
    runCapture(index: number) {
        return this.services.runCapture(index);
    }
    readonly demonstrateOrdering = (): void => {
        if (this.disposed || !this.sourceInputReady()) return;
        const phases: string[] = [],
            write = Promise.resolve().then(() => this.settingsCell.set({ mode: "inspect" }));
        const document = this.workspace.document(this.source.documentId);
        const result = this.workspace.edit({
            documentId: document.documentId,
            expectedRevision: document.revision,
            origin: "host",
            edits: [{ from: document.buffer.length, to: document.buffer.length, insert: "Q" }]
        });
        phases.push(`edit:${result.status === "done"}`);
        void this.track(
            this.submitRun(async (submission) => {
                phases.push(`run:${submission.settings.mode}`);
            }).catch((error) => this.reportError(error))
        );
        void this.track(
            write
                .then(async () => {
                    if (this.disposed) return;
                    phases.push(`write:${this.settingsCell.get().mode}`);
                    await this.submitRun(async (submission) => {
                        phases.push(`run:${submission.settings.mode}`);
                    });
                    this.updateActivity({ ordering: Object.freeze(phases) });
                })
                .catch((error) => this.reportError(error))
        );
    };
    readonly setPath = (path: string): void =>
        this.safe(() => {
            this.configurationSave.updateValue({ ...this.connection.getSnapshot().value, path });
        });
    readonly move = (): void => this.safe(this.presentation.move);
    readonly toggleViews = (): void => {
        this.presentation.toggleViews();
    };
    readonly openClosePrompt = (): void => this.safe(this.presentation.openClosePrompt);
    readonly confirmClose = (): void =>
        this.safe(() => {
            if (!this.presentation.confirmClose()) this.reportError(new Error("Close confirmation expired."));
            this.collectLoadedDocument();
        });
    readonly replacePrimary = (): void =>
        this.safe(() => {
            this.presentation.replacePrimary();
            this.collectLoadedDocument();
        });
    readonly reopenPrimary = (): void =>
        this.safe(() => {
            this.presentation.reopenPrimary();
            this.collectLoadedDocument();
        });
    readonly beginDeferredLoad = (): void => this.safe(this.loadedSlot.begin);
    readonly reopenLoaded = (): void => this.safe(this.loadedSlot.reopen);
    readonly discardLoadedSource = (): void => this.safe(this.loadedSlot.discard);
    readonly finishLoad = (): void => {
        this.loadedSlot.finish();
    };
    readonly cancelClose = (): void => {
        this.presentation.cancelClose();
    };
    readonly clearError = (): void => {
        this.presentation.clearError();
    };
    readonly injectFormError = (): void => {
        this.presentation.injectFormError();
    };
    readonly recover = (): void => {
        this.presentation.recover();
    };
    startBackground(): void {
        if (this.disposed || this.timer !== undefined) return;
        this.timer = setInterval(() => this.updateActivity({ background: this.activityCell.get().background + 1 }), 50);
    }
    debug() {
        const source = this.workspace.document(this.source.documentId),
            metadata = this.source.metadata.getSnapshot(),
            form = this.connection.getSnapshot();
        return {
            diagnostics: this.workspace.metrics(),
            layout: this.layout.getSnapshot(),
            activity: this.activity.getSnapshot(),
            source: {
                id: this.source.documentId,
                uri: this.workspace.document(this.source.documentId).language!.uri,
                revision: source.revision,
                length: source.buffer.length,
                serverVersion: metadata.serverVersion,
                dirty: metadata.dirty,
                saveStatus: metadata.saveStatus
            },
            ...this.sourceReview.debug(),
            ...this.services.debug(),
            lastError:
                this.reportedError instanceof Error
                    ? {
                          name: this.reportedError.name,
                          message: this.reportedError.message,
                          stack: this.reportedError.stack
                      }
                    : null,
            history: this.workspace.observeHistory(this.source.documentId).getSnapshot(),
            configuration: {
                id: this.configurationSave.id,
                revision: form.revision,
                dirty: form.dirty,
                serverVersion: form.serverVersion,
                saveStatus: form.saveStatus
            },
            configurationSave: this.configurationSave.debug(),
            proposalTransactionMs: this.proposalTransactionMs,
            pendingCommands: this.operations.size,
            inputRecovery: this.recoveryCell.get().items.map((item) => ({
                documentId: item.documentId,
                expectedRevision: item.expectedRevision,
                reason: item.reason,
                contextFrom: item.contextFrom,
                attemptedUnits: item.attemptedText.length
            })),
            hostSubscriptions:
                this.presentation.subscriptions() +
                this.activityCell.count() +
                this.settingsCell.count() +
                this.recoveryCell.count() +
                this.sourceReview.subscriptions() +
                this.configurationSave.debug().subscriptions,
            inputCaptureGuards: this.inputCaptureGuards.size,
            loadPending: this.loadedSlot.pending,
            disposed: this.disposed
        };
    }
    dispose(): Promise<void> {
        if (this.disposal) return this.disposal;
        this.disposed = true;
        this.proposal = undefined;
        this.sourceReview.dispose();
        this.configurationSave.dispose();
        this.inputCaptureGuards.clear();
        if (this.timer !== undefined) clearInterval(this.timer);
        this.timer = undefined;
        this.services.dispose();
        this.updateActivity({ pendingRuns: 0 });
        this.presentation.dispose();
        this.loadedSlot.dispose();
        this.disposal = Promise.allSettled([...this.operations]).then(() => {});
        return this.disposal;
    }
}
