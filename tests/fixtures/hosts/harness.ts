import { requireDone } from "../../helpers/require-done.ts";
import { createWorkingSource } from "./working-source.ts";
import type { HostController } from "./controller.ts";
import type { ViewBindings } from "./bindings.ts";
import type { HostLifecycle } from "./lifecycle.ts";
import type { DocumentId, HistorySnapshot, Selection, TextEdit, TextResourceHandle } from "../../../src/index.ts";
import type { JsonValue } from "../../../src/protocol/index.ts";

type TransferTargetSnapshot = Readonly<{
    documentId: DocumentId;
    revision: number;
    text: string;
    history: HistorySnapshot;
}>;

function createHostHarness(
    controller: HostController,
    bindings: ViewBindings,
    lifecycle: HostLifecycle,
    commits: () => Readonly<{ form: number; metadata: number }>
) {
    let transferTarget: TextResourceHandle | undefined;
    const inactive = new Set<TextResourceHandle>();
    const seedInactiveDocuments = () => {
        if (lifecycle.disposed || inactive.size)
            throw new Error("Inactive workload can be created once on a live host.");
        for (let index = 0; index < 100; index++) {
            const resource = createWorkingSource(
                controller.workspace,
                `inactive-${index}`,
                `Inactive ${index}`,
                { text: `// inactive ${index}\r\n` + "row Δ😀\r\n".repeat(1000) },
                "host-workload"
            );
            inactive.add(resource);
            lifecycle.onDispose(async () => {
                inactive.delete(resource);
                // Provider bindings release their leases after workspace notifications.
                await Promise.resolve();
                controller.workspace.release(resource.documentId);
            });
        }
    };
    const inactiveDocuments = () =>
        [...inactive].map((resource) => ({
            id: resource.documentId,
            revision: resource.getSnapshot()!.revision,
            dirty: resource.metadata.getSnapshot().dirty
        }));
    const transferSnapshot = (): TransferTargetSnapshot => {
        if (!transferTarget) throw new Error("No transfer target is mounted.");
        const current = controller.workspace.document(transferTarget.documentId);
        return {
            documentId: transferTarget.documentId,
            revision: current.revision,
            text: current.buffer.slice(0, current.buffer.length),
            history: controller.workspace.observeHistory(transferTarget.documentId).getSnapshot()
        };
    };
    const fixture = Object.freeze({
        ready: true,
        get settled() {
            return !lifecycle.disposed && bindings.settled();
        },
        snapshot: () => {
            const state = controller.debug(),
                views = bindings.debug();
            return {
                ...state,
                hostSubscriptions:
                    state.hostSubscriptions +
                    views.language.subscriptions +
                    views.tablePaste.subscriptions +
                    views.domain.subscriptions +
                    views.navigation.subscriptions +
                    views.project.subscriptions +
                    views.signature.subscriptions +
                    views.rename.subscriptions +
                    views.actions.subscriptions +
                    views.links.subscriptions +
                    views.colors.subscriptions,
                bindings: views,
                commits: commits()
            };
        },
        editSource: (expectedRevision: number, edits: readonly TextEdit[]) =>
            controller.workspace.edit({
                documentId: controller.source.documentId,
                expectedRevision,
                edits,
                origin: "host",
                kind: "live"
            }),
        previewProposal: controller.previewProposalText,
        applyProposal: controller.applyProposal,
        runCapture: (index: number) => controller.runCapture(index),
        setPath: controller.setPath,
        recoveryText: () => controller.recoveryText(),
        finishRun: controller.finishRun,
        failRun: controller.failRun,
        finishSave: controller.finishSave,
        failSave: controller.failSave,
        externalWrite: (text: string) => controller.externalWrite(text),
        finishConflictReview: controller.finishConflictReview,
        saveReviewedSource: controller.saveReviewedSource,
        configurationCapture: () => controller.configurationSave.capture(),
        range: (from: number, to: number) =>
            controller.workspace.document(controller.source.documentId).buffer.slice(from, to),
        referenceRange: (from: number, to: number) => bindings.referenceRange(from, to),
        onSourceRender: (id: "primary" | "secondary" | "comparison", listener: () => void) =>
            bindings.onSourceRender(id, listener),
        selectSource: (id: "primary" | "secondary", revision: number, selection: Selection) =>
            bindings.selectSource(id, revision, selection),
        selectSourceSet: (
            id: "primary" | "secondary" | "comparison",
            revision: number,
            ranges: readonly Selection[],
            primary = 0
        ) => bindings.selectSourceSet(id, revision, ranges, primary),
        configureSource: (
            id: "primary" | "secondary" | "comparison",
            configuration: import("../../../src/browser/index.ts").LanguageConfiguration
        ) => bindings.configureSource(id, configuration),
        setSourceReadOnly: (value: boolean) =>
            controller.workspace.setCapabilities(controller.source.documentId, {
                edit: value ? ["host"] : ["human", "host", "agent"],
                save: true
            }),
        openTransferTarget: (text: string) => {
            if (lifecycle.disposed || transferTarget) throw new Error("Transfer target cannot be mounted.");
            lifecycle.unmount();
            const resource = createWorkingSource(controller.workspace, "transfer-text", "Transfer target", {
                text: text
            });
            transferTarget = resource;
            controller.setSecondary(resource.documentId);
            const target = controller.panes.secondary.getSnapshot();
            lifecycle.onDispose(async () => {
                if (controller.panes.secondary.getSnapshot() === target) controller.setSecondary(null);
                await Promise.resolve();
                controller.workspace.release(resource.documentId, { discard: true });
                transferTarget = undefined;
            });
            lifecycle.mount();
        },
        transferSnapshot,
        editTransferTarget: (expectedRevision: number, edits: readonly TextEdit[]) =>
            controller.workspace.edit({
                documentId: transferSnapshot().documentId,
                expectedRevision,
                edits,
                origin: "host"
            }),
        setTransferReadOnly: (value: boolean) => {
            if (!transferTarget) throw new Error("No transfer target is mounted.");
            controller.workspace.setCapabilities(transferTarget.documentId, {
                edit: value ? ["host"] : ["human", "host"],
                save: true
            });
        },
        setProviderDelay: (delay: number) => bindings.language.setDelay(delay),
        providerCustom: (method: string, params: JsonValue) =>
            requireDone(bindings.projectScope.request(method, params)),
        providerState: () => bindings.language.state.getSnapshot().provider,
        requestProvider: bindings.language.request,
        setDomainDelay: (delay: number) => {
            if (!Number.isFinite(delay) || delay < 0 || delay > 10000) throw new RangeError("Invalid domain delay.");
            bindings.domain.fixture.delay = delay;
        },
        faultDomainNext: (fault: "malformed" | "failure" | "late") => {
            bindings.domain.fixture.fault = fault;
        },
        releaseNavigationCompanion: () => bindings.navigation.releaseCompanion(),
        faultProjectNext: bindings.project.fixture.faultNext,
        faultSignatureNext: bindings.signature.fixture.faultNext,
        requestSignature: bindings.signature.inspect,
        faultColorsNext: bindings.colors.fixture.faultNext,
        requestColors: bindings.colors.discover,
        previewColor: bindings.colors.preview,
        faultLinksNext: bindings.links.fixture.faultNext,
        requestLinks: bindings.links.discover,
        setLinkAlias: (module: string, document: DocumentId | null) => bindings.links.setAlias(module, document),
        editLinkTarget: (id: DocumentId, revision: number, edits: readonly TextEdit[]) =>
            controller.workspace.edit({ documentId: id, expectedRevision: revision, origin: "host", edits }),
        faultActionNext: bindings.actions.fixture.faultNext,
        faultIdleAction: () => bindings.actions.faultIdle(),
        requestAction: bindings.actions.request,
        faultIdleProject: () => bindings.project.faultIdle(),
        setProjectTargetReadOnly: (id: DocumentId, value: boolean) => {
            const resource = controller.workspace.resource(id),
                metadata = resource.metadata.getSnapshot();
            controller.workspace.setCapabilities(resource.documentId, {
                ...metadata.capabilities,
                edit: value ? ["host"] : ["human", "host", "agent"]
            });
        },
        navigationDocument: (id: DocumentId) => {
            const doc = controller.workspace.document(id);
            return {
                revision: doc.revision,
                length: doc.buffer.length,
                text: doc.buffer.slice(0, Math.min(4096, doc.buffer.length))
            };
        },
        inspectSymbol: (id: "primary" | "secondary" | "comparison") => bindings.hover.inspectCaret(id),
        faultHoverNext: (id: string, value: "malformed" | "failure" | "markup") => bindings.hover.faultNext(id, value),
        seedInactiveDocuments,
        inactiveDocuments,
        unmount: lifecycle.unmount,
        mount: lifecycle.mount,
        dispose: lifecycle.dispose
    });
    return fixture;
}

export function installHostHarness(...args: Parameters<typeof createHostHarness>): void {
    window.hostFixture = createHostHarness(...args);
}

declare global {
    interface Window {
        hostFixture: ReturnType<typeof createHostHarness>;
    }
}
