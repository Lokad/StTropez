import { createWorkingSource } from "./working-source.ts";
import type { DocumentId, TextResourceHandle, Workspace } from "../../../src/index.ts";
import type { HostLayout } from "./layout.ts";

/** Temporary documents retain unsaved edits after their pane closes. */
export class HostLoadedSource {
    private readonly workspace: Workspace;
    private readonly layout: HostLayout;
    private loaded: TextResourceHandle | undefined;
    private get live(): TextResourceHandle | undefined {
        return this.loaded?.getSnapshot() ? this.loaded : undefined;
    }
    private pendingLoad: (() => void) | undefined;
    private discardLoaded: Readonly<{ resource: TextResourceHandle; revision: number }> | undefined;
    private collecting = false;
    private readonly detachedCleanup = new Set<(documentId: DocumentId) => void>();
    private disposed = false;
    constructor(workspace: Workspace, layout: HostLayout) {
        this.workspace = workspace;
        this.layout = layout;
    }
    get pending(): boolean {
        return this.pendingLoad !== undefined;
    }
    registerDetachedCleanup(cleanup: (documentId: DocumentId) => void): () => void {
        if (this.disposed) return () => {};
        this.detachedCleanup.add(cleanup);
        return () => {
            this.detachedCleanup.delete(cleanup);
        };
    }
    /** Clean temporary loads are evicted only after all presentations and operations detach. */
    collect(): void {
        const loaded = this.live;
        if (!loaded || this.pending || this.collecting) return;
        const state = loaded.getSnapshot()!,
            discard = this.discardLoaded?.resource === loaded && this.discardLoaded.revision === state.revision;
        if (this.discardLoaded && !discard) {
            this.discardLoaded = undefined;
            if (loaded.metadata.getSnapshot().dirty)
                this.layout.error("Loaded source changed after the discard request. Reopen it or discard again.");
        }
        if (
            (loaded.metadata.getSnapshot().dirty && !discard) ||
            this.layout.primaryContains(loaded.documentId) ||
            this.layout.panes.secondary.getSnapshot().documentId === loaded.documentId
        )
            return;
        this.collecting = true;
        try {
            for (const cleanup of this.detachedCleanup) cleanup(loaded.documentId);
            const latest = loaded.getSnapshot()!;
            if (loaded.metadata.getSnapshot().dirty && (!discard || latest.revision !== state.revision)) {
                this.discardLoaded = undefined;
                this.layout.error("Loaded source changed during cleanup. Reopen it or discard again.");
                return;
            }
            this.workspace.release(loaded.documentId, { discard: discard && latest.revision === state.revision });
            this.discardLoaded = undefined;
        } finally {
            this.collecting = false;
        }
    }
    readonly begin = (): void => {
        if (this.disposed) return;
        if (this.pending) throw new Error("A fixture load is already pending.");
        if (this.live?.metadata.getSnapshot().dirty) {
            this.layout.error(
                "Loaded source has unsaved changes. Reopen or explicitly discard it before starting another load."
            );
            return;
        }
        const target = this.layout.targetText(null);
        this.layout.surface("loading");
        this.pendingLoad = () => {
            if (this.disposed || this.layout.panes.primary.getSnapshot().generation !== target.generation) {
                this.collect();
                return;
            }
            this.loaded =
                this.live ??
                createWorkingSource(
                    this.workspace,
                    "loaded-" + this.workspace.getSnapshot().revision,
                    "Loaded source",
                    { text: "loaded resource", serverVersion: "loaded-v1" }
                );
            this.layout.targetText(this.loaded.documentId);
            this.layout.surface("text");
        };
    };
    readonly reopen = (): void => {
        const loaded = this.live;
        if (this.disposed || !loaded || this.pending) return;
        this.layout.targetText(loaded.documentId);
        this.layout.surface("text");
    };
    readonly discard = (): void => {
        const loaded = this.live;
        if (this.disposed || !loaded || this.pending) return;
        this.discardLoaded = { resource: loaded, revision: loaded.getSnapshot()!.revision };
        if (this.layout.primaryContains(loaded.documentId)) this.layout.reopenPrimary();
        this.collect();
    };
    readonly finish = (): void => {
        const finish = this.pendingLoad;
        this.pendingLoad = undefined;
        finish?.();
    };
    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.finish();
        this.detachedCleanup.clear();
    }
}
