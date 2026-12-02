import { completed, failed, stale, type Outcome } from "../core/outcome.ts";
import { emptyList } from "../core/empty-list.ts";
import { invalidType, invalidRange, isPositiveInteger } from "../core/bounds.ts";
import { publishDiagnosticsMethod, applyEditMethod, didChangeMethod, executeCommandMethod } from "./lsp-methods.ts";
import {
    asError,
    wireLimits,
    isLspUri,
    isLspIdentityPart,
    ProtocolDecodeError,
    rpcCodes,
    cancelledRequest,
    throwStaleRequest,
    closedConnection,
    RpcError
} from "./wire.ts";
import type { DocumentId, DocumentLanguage, DocumentSnapshot, ResourceLease, Workspace } from "../core/workspace.ts";
import { NotificationScope, Store } from "../core/observable.ts";
import { anchoredRange, positionChanges } from "../core/positions.ts";
import type { Observable, ObservableListener } from "../core/observable.ts";
import { TextBuffer } from "../core/text-buffer.ts";
import { cooperateDuringScan, LspLineIndex } from "./lsp-positions.ts";
import { defaultDocumentUnits, LspSession, updateBinding } from "./lsp-session.ts";
import type {
    LspSessionMetrics,
    LspCommandCall,
    LspCommandAuthorization,
    LspRequestHandler,
    LspDocument,
    LspDocumentCapture,
    LspDocumentFeature,
    LspFeature,
    LspDocumentSnapshot,
    LspSessionOptions,
    LspSessionSnapshot
} from "./lsp-session.ts";
import {
    customRequest,
    rawRequest,
    readRequest,
    requestContext,
    scopeRequestHandler,
    type WireRequest,
    type CancelSignal
} from "./lsp-scope-requests.ts";
import type { JsonValue } from "./wire.ts";
import { decodeLspDiagnostics } from "./lsp-features.ts";
import type { LspDiagnostics } from "./lsp-features.ts";
import type { LspResolvedTarget, LspTargetResolver, LspTargetContext, LspTargetSource } from "./lsp-targets.ts";

/** Current connection, document binding and scope counts. */
export interface LspWorkspaceMetrics {
    readonly disposed: boolean;
    readonly commandQuarantined: boolean;
    readonly scopes: number;
    readonly documents: number;
    readonly documentParticipants: number;
    readonly protocol: LspSessionMetrics;
}
export interface LspScopeAccess {
    /** Commands offered by the connected server. */
    readonly commandNames: () => readonly string[];
    /** Synchronize this scope before sending a cancellable custom request. */
    readonly request: (
        method: string,
        params?: JsonValue,
        options?: Readonly<{ signal?: CancelSignal; timeoutMs?: number }>
    ) => Promise<Outcome<JsonValue, "disconnected">>;
    /** Send pending document changes before reading the server’s current version. */
    readonly flush: () => Promise<void>;
}
export type LspReadRequest = LspScopeAccess &
    Pick<LspSession, "requestDocument"> &
    Readonly<{ [rawRequest]: WireRequest; dispose: () => void }>;
export const beginReadRequest = Symbol("LSP read request");
export const bindProject = Symbol("bind captured documents");
/** Optional host custom-message preparation, inside the feature's captured request lifetime. */
export type LspPrepare = (scope: LspScopeAccess) => Promise<unknown>;
/** Own document bindings, requests and subscriptions that share a workspace connection. */
export interface LspWorkspaceScope extends Observable<LspWorkspaceSnapshot>, Pick<LspScopeAccess, "request" | "flush"> {
    /** Retain a workspace document in this scope and return its protocol binding. */
    readonly attachDocument: (documentId: DocumentId) => LspDocument;
    /** Replace the set of project documents retained by this scope. */
    readonly setDocuments: (documents: readonly DocumentSnapshot[]) => ReadonlyMap<string, LspDocument>;
    /** Capture synchronized project documents by URI. */
    readonly captureProject: (
        method?: LspFeature,
        documents?: Iterable<LspDocument>
    ) => ReadonlyMap<string, LspDocumentCapture>;
    /** Receive custom notifications until this scope closes. */
    readonly onNotification: (
        method: string,
        handler: (params: unknown, epoch: number) => void | Promise<void>
    ) => () => void;
    /** Release the documents and subscriptions held by this scope. */
    readonly dispose: () => void;
}
export const featureScope = Symbol("language feature scope");
export interface FeatureScope
    extends
        LspWorkspaceScope,
        Pick<
            LspSession,
            | "bindDocument"
            | "synchronized"
            | "requestDocument"
            | "canRequest"
            | "featureOptions"
            | "commandNames"
            | "requestCommand"
            | "notify"
            | "onRequest"
            | "metrics"
        > {
    readonly flush: (documents?: Iterable<LspDocument>) => Promise<void>;
    /** Start or join the owner's shared connection; cancellation expires only this scope's wait. */
    readonly ensureConnected: () => Promise<void>;
    /** Cancel this scope's intents, retaining its bindings, handlers and shared connection. */
    readonly cancel: () => void;
    /** Cancel intents and release this scope's handlers and document participation. */
    readonly dispose: () => void;
    /** @internal */
    readonly [rawRequest]: WireRequest;
    /** @internal */
    readonly [beginReadRequest]: (interrupted: () => void, documents: () => Iterable<LspDocument>) => LspReadRequest;
    /** @internal */
    readonly [bindProject]: (documents: readonly DocumentSnapshot[]) => ReadonlyMap<string, LspDocument>;
    /** Read-only handle/snapshot validation, including Workspace edits not yet synchronized. */
    readonly isDocumentCurrent: (document: LspDocument, snapshot: LspDocumentSnapshot) => boolean;
    /** Binding/connection authority independent of this scope's request generation; no new retention. */
    readonly captureBinding: (document: LspDocument, method?: LspFeature) => LspBindingCapture | undefined;
    /** Observe diagnostic reports for the specified binding. */
    readonly observeDiagnostics: (document: LspDocument) => Observable<LspDiagnosticState>;
    /** Capture authorization for a negotiated server command. */
    readonly reserveCommand: (applyEdit?: LspRequestHandler) => Readonly<{
        requestCommand: (
            command: string,
            args?: readonly JsonValue[],
            timeoutMs?: number,
            authorization?: LspCommandAuthorization
        ) => LspCommandCall<JsonValue>;
        isCurrent: () => boolean;
        dispose: () => void;
    }>;
    /** Resolve a server URI to a workspace edit or navigation target. */
    readonly resolveTarget: (uri: string, context: LspTargetContext) => Promise<LspResolvedTarget | undefined>;
    /** Route deferred host callback failures through the provider's existing onError policy. */
    readonly reportError: (error: unknown) => void;
}
export interface LspBindingCapture {
    /** Locally captured protocol identity and document revision. */
    readonly document: LspDocumentSnapshot;
    /** Current local snapshot, including edits awaiting synchronization; undefined after binding authority expires. */
    readonly getSnapshot: () => DocumentSnapshot | undefined;
}
export interface LspDiagnosticState {
    readonly status: "empty" | "current" | "pending" | "expired";
    readonly result: LspDiagnostics | null;
    /** Provider result still belongs to the synchronized source; always false for mapped pending results. */
    readonly isCurrent: () => boolean;
    /** Display/navigation offsets still belong to the local source, including mapped pending results. */
    readonly isPlacementCurrent: () => boolean;
}
export interface LspWorkspaceSnapshot extends LspSessionSnapshot {
    readonly commandAvailable: boolean;
    readonly commandRequiresReconnect: boolean;
}
const emptyDiagnostics: LspDiagnosticState = Object.freeze({
    status: "empty",
    result: null,
    isCurrent: () => false,
    isPlacementCurrent: () => false
});
const expiredDiagnostics: LspDiagnosticState = Object.freeze({ ...emptyDiagnostics, status: "expired" });
/** Configure the shared session, diagnostic delivery and host resolution of unopened targets. */
export interface LspWorkspaceOptions extends LspSessionOptions {
    /** Authorize an opaque URI and return a project document or read-only contents. */
    readonly resolveTarget?: LspTargetResolver;
    /** Follow workspace language documents and deliver each accepted server report once. */
    readonly onDiagnosticReport?: (documentId: DocumentId, report: LspDiagnostics) => void;
    /** Limit how many independent request scopes may be live at once. */
    readonly maxScopes?: number;
}

type DocumentEntry = {
    documentId: DocumentId;
    language: DocumentLanguage;
    binding: LspDocument;
    lease?: ResourceLease;
    project: boolean;
    source: Observable<DocumentSnapshot | undefined>;
    active: boolean;
    queued: boolean;
    stop: () => void;
    users: Set<() => void>;
    diagnostics: Store<LspDiagnosticState>;
};
type Scope = { active: boolean; generation: number; close: () => void; interruptions: Set<() => void> };
type CommandReply = { epoch: number; id?: number; received: boolean };
type CommandIntent = {
    scope: Scope;
    epoch: number;
    generation: number;
    registrationGeneration: number;
    reply?: CommandReply;
    cancelled: boolean;
    listeners: Set<() => void>;
    applyEdit: LspRequestHandler | undefined;
};
export function sameDocument(live: DocumentSnapshot | undefined, snapshot: DocumentSnapshot): boolean {
    return (
        live?.key === snapshot.key &&
        live.documentId === snapshot.documentId &&
        live.revision === snapshot.revision &&
        live.buffer === snapshot.buffer &&
        live.language === snapshot.language
    );
}

/** One explicitly owned provider connection and synchronization stream per workspace/configuration.
 * Feature scopes own requests and document participation; they never own the shared transport.
 */
export class LspWorkspace {
    readonly #workspace: Workspace;
    readonly #options: LspWorkspaceOptions;
    readonly #session: LspSession;
    readonly #documents = new Map<DocumentId, DocumentEntry>();
    readonly #followDocuments?: () => void;
    readonly #uris = new Map<string, DocumentEntry>();
    readonly #scopes = new Set<Scope>();
    readonly #notifications: NotificationScope;
    readonly #store: Store<LspWorkspaceSnapshot>;
    readonly #observers = new Set<() => void>();
    readonly #stopState: () => void;
    readonly #stopApply: (() => void) | undefined;
    readonly #stopDiagnostics: (() => void) | undefined;
    #notificationQueued = false;
    #changed = new Set<Store<unknown>>();
    #disposed = false;
    #disconnectGeneration = 0;
    #command: CommandIntent | undefined;
    #abandoned: CommandReply | undefined;
    /** Read the latest published state synchronously. */
    readonly getSnapshot: () => LspWorkspaceSnapshot;
    /** Register a state listener and return the function that removes it. */
    readonly subscribe: (listener: ObservableListener) => () => void;

    /** @internal Browser attachments must bind documents from the provider's workspace. */
    ownsWorkspace(workspace: Workspace): boolean {
        return this.#workspace === workspace;
    }

    /** @internal Include host preparation in the configured feature request deadline. */
    scheduleFeatureDeadline(expire: () => void): () => void {
        return this.#options.schedule(this.#options.rpc?.timeoutMs ?? wireLimits.timeoutMs, expire);
    }

    constructor(workspace: Workspace, options: LspWorkspaceOptions) {
        this.#workspace = workspace;
        this.#options = options;
        if (!isPositiveInteger(options.maxScopes ?? wireLimits.scopes)) invalidRange("provider scope limit");
        this.#notifications = workspace.createNotificationScope((error) => this.#report(error));
        this.#session = new LspSession(options, (epoch, id) => {
            const reply = this.#abandoned ?? this.#command?.reply;
            if (!reply || reply.epoch !== epoch) return false;
            const acknowledge = () => {
                if (reply.id !== id) return false;
                reply.received = true;
                if (this.#abandoned === reply) {
                    this.#abandoned = undefined;
                    this.#publishCommand();
                }
                return true;
            };
            if (reply.id !== undefined) return acknowledge();
            // A synchronous transport may reply inside send, before requestCommand returns its ID.
            void Promise.resolve().then(acknowledge);
            return false;
        });
        this.#store = new Store(this.#snapshotState(), this.#notifications);
        this.getSnapshot = this.#store.observable.getSnapshot;
        this.subscribe = (listener) => {
            this.#writable();
            return this.#store.observable.subscribe(listener);
        };
        this.#stopState = this.#session.subscribe(() => {
            const next = this.#session.getSnapshot();
            if (next.phase !== "ready" || next.epoch !== this.#store.get().epoch)
                for (const entry of this.#documents.values()) this.#expireDiagnostics(entry);
            if (
                this.#command &&
                (this.#command.epoch !== next.epoch ||
                    this.#command.registrationGeneration !== next.registrationVersion(executeCommandMethod))
            )
                this.#endCommand(this.#command, this.#command.epoch === next.epoch);
            if (this.#abandoned?.epoch !== next.epoch) this.#abandoned = undefined;
            this.#store.set(this.#snapshotState(), this.#changed);
            // Bind/close operations finish their ownership changes before observers can react.
            this.#queueDelivery();
        });
        this.#stopDiagnostics =
            options.diagnostics !== false
                ? this.#session.onNotification(publishDiagnosticsMethod, (value) => {
                      const uri = value && typeof value === "object" && "uri" in value ? value.uri : undefined;
                      const entry = typeof uri === "string" ? this.#uris.get(uri) : undefined;
                      if (!entry) return;
                      const sent = this.#session.synchronized(entry.binding);
                      if (!sent) return;
                      const isCurrent = () => {
                          const now = this.#session.synchronized(entry.binding);
                          return this.#live(entry) && now?.epoch === sent.epoch && now.version === sent.version;
                      };
                      let result: LspDiagnostics;
                      try {
                          result = decodeLspDiagnostics(value, Object.freeze({ ...sent, isCurrent }));
                      } catch (error) {
                          if (
                              !(error instanceof ProtocolDecodeError) &&
                              !(error instanceof RpcError && error.code === rpcCodes.contentModified)
                          )
                              throw error;
                          return;
                      }
                      entry.diagnostics.set(
                          Object.freeze({ status: "current", result, isCurrent, isPlacementCurrent: isCurrent }),
                          this.#changed
                      );
                      this.#queueDelivery();
                      options.onDiagnosticReport?.(entry.documentId, result);
                  })
                : undefined;
        if (options.onDiagnosticReport && options.diagnostics !== false) {
            const rejected = new WeakSet<DocumentSnapshot>();
            let pending = true;
            const follow = () => {
                if (!pending || this.#disposed) return;
                pending = false;
                for (const doc of workspace.getSnapshot().documents) {
                    if (!doc.language) continue;
                    const entry = this.#documents.get(doc.documentId);
                    if (!entry && !this.#reserve(doc.buffer.length, false)) continue;
                    try {
                        const binding = entry?.language === doc.language ? entry : this.#document(doc.documentId);
                        binding.project = true;
                    } catch (error) {
                        if (!rejected.has(doc)) {
                            rejected.add(doc);
                            this.#report(error);
                        }
                    }
                }
            };
            this.#followDocuments = follow;
            follow();
            this.#observers.add(
                workspace.subscribe((afterDelivery) => {
                    pending = true;
                    afterDelivery(follow);
                })
            );
        }
        this.#stopApply = options.applyEdit
            ? this.#session.onRequest(applyEditMethod, (value, context) => {
                  const owner = this.#command;
                  if (
                      !owner?.reply ||
                      owner.reply.received ||
                      !owner.applyEdit ||
                      !this.#commandCurrent(owner) ||
                      owner.epoch !== context.epoch
                  )
                      return { applied: false, failureReason: "No available captured command review intent." };
                  const isCurrent = () => context.isCurrent() && !owner.reply?.received && this.#commandCurrent(owner);
                  const captured = requestContext(
                      context,
                      isCurrent,
                      (notify) => {
                          const stop = context.onCancel(notify);
                          owner.listeners.add(notify);
                          return () => {
                              stop();
                              owner.listeners.delete(notify);
                          };
                      },
                      (error) => this.#report(error)
                  );
                  return owner.applyEdit(value, captured);
              })
            : undefined;
    }
    #report(error: unknown): void {
        try {
            this.#options.onError?.(asError(error));
        } catch {
            /* Reporting cannot prevent cleanup. */
        }
    }
    #commandCurrent(intent: CommandIntent): boolean {
        const state = this.#session.getSnapshot();
        return (
            this.#command === intent &&
            !intent.cancelled &&
            intent.scope.active &&
            intent.scope.generation === intent.generation &&
            state.phase === "ready" &&
            state.epoch === intent.epoch &&
            state.registrationVersion(executeCommandMethod) === intent.registrationGeneration
        );
    }
    #endCommand(intent: CommandIntent, quarantine: boolean, cancelled = true): void {
        if (quarantine && intent.reply && !intent.reply.received && this.#session.getSnapshot().epoch === intent.epoch)
            this.#abandoned = intent.reply;
        if (cancelled) intent.cancelled = true;
        if (this.#command === intent) this.#command = undefined;
        for (const listener of [...intent.listeners]) listener();
        intent.listeners.clear();
        this.#publishCommand();
    }
    #publishCommand(): void {
        this.#store.set(this.#snapshotState(), this.#changed);
        this.#queueDelivery();
    }
    #snapshotState(): LspWorkspaceSnapshot {
        const state = this.#session.getSnapshot(),
            commandRequiresReconnect = this.#abandoned?.epoch === state.epoch;
        return Object.freeze({
            ...state,
            commandAvailable: state.phase === "ready" && !this.#command && !commandRequiresReconnect,
            commandRequiresReconnect
        });
    }
    #writable(): void {
        this.#notifications.assertWritable();
        if (this.#disposed) throw closedConnection("Provider owner is disposed.");
    }
    #deliver(): void {
        this.#notificationQueued = false;
        const changed = this.#changed;
        this.#changed = new Set();
        if (changed.size) this.#notifications.deliver([...changed]);
    }
    #queueDelivery(): void {
        if (!this.#notificationQueued) {
            this.#notificationQueued = true;
            void Promise.resolve()
                .then(() => this.#deliver())
                .catch((error) => this.#report(error));
        }
    }
    #expireDiagnostics(entry: DocumentEntry): void {
        const before = entry.diagnostics.get();
        if (before.result === null) return;
        entry.diagnostics.set(expiredDiagnostics, this.#changed);
        this.#queueDelivery();
    }
    #mapDiagnostics(entry: DocumentEntry): void {
        const before = entry.diagnostics.get(),
            result = before.result;
        if (!result) return;
        const next = entry.source.getSnapshot(),
            session = this.#session.getSnapshot();
        if (!next || next.language !== entry.language || session.phase !== "ready") {
            this.#expireDiagnostics(entry);
            return;
        }
        if (next.revision === result.snapshotRevision) return;
        if (next.change?.previousRevision !== result.snapshotRevision) {
            this.#expireDiagnostics(entry);
            return;
        }
        const mapping = next.change.mapping;
        const items = result.items.flatMap((item) => {
            if (item.placement !== "placed") return [item];
            const range = mapping.mapRange(
                anchoredRange(mapping.oldLength, item.from!, item.to!, { onDelete: "invalidate" })
            );
            return range ? [Object.freeze({ ...item, from: range.from, to: range.to })] : [];
        });
        const isPlacementCurrent = () => {
            if (!entry.active) return false;
            const now = entry.source.getSnapshot(),
                provider = this.#session.getSnapshot();
            return (
                provider.phase === "ready" &&
                provider.epoch === session.epoch &&
                now?.language === entry.language &&
                now.revision === next.revision &&
                now.buffer === next.buffer
            );
        };
        // Preserve provider version, original wire ranges and metadata as provenance, not fresh edit authority.
        entry.diagnostics.set(
            Object.freeze({
                status: "pending",
                result: Object.freeze({ ...result, snapshotRevision: next.revision, items: Object.freeze(items) }),
                isCurrent: () => false,
                isPlacementCurrent
            }),
            this.#changed
        );
        this.#queueDelivery();
    }
    /** Read the current host mapping/capabilities without acquiring document participation. */
    queryFeatureOptions(
        method: LspDocumentFeature,
        document: DocumentSnapshot
    ): readonly Readonly<Record<string, JsonValue>>[] {
        if (this.#disposed) return emptyList;
        const current = this.#workspace.observeDocument(document.documentId).getSnapshot();
        if (!sameDocument(current, document)) throwStaleRequest();
        const info = document.language;
        return info ? this.#session.queryFeatureOptions(method, info) : emptyList;
    }
    #reserve(length: number, foreground: boolean, replacing?: DocumentEntry) {
        let { slots, units } = this.#session.capacityFor(length, replacing?.binding.getSnapshot().buffer.length);
        if (slots <= 0 && units <= 0) return true;
        if (!foreground || !Number.isFinite(units)) return false;
        const release = [];
        for (const entry of this.#documents.values()) {
            if (!entry.project || entry.users.size || entry === replacing) continue;
            release.push(entry);
            slots--;
            units -= entry.binding.getSnapshot().buffer.length;
            if (slots <= 0 && units <= 0) {
                for (const candidate of release) this.#closeDocument(candidate);
                return true;
            }
        }
        return false;
    }
    #document(documentId: DocumentId, foreground = false): DocumentEntry {
        this.#writable();
        const current = this.#workspace.document(documentId),
            info = current.language;
        if (!info)
            throw new Error("Set the document URI and language id with setDocumentLanguage before attaching it.");
        const old = this.#documents.get(documentId);
        if (old?.language === info) {
            this.#synchronize(old, foreground);
            if (!old.active) throwStaleRequest();
            return old;
        }
        if (old) this.#closeDocument(old);
        const owner = this.#uris.get(info.uri);
        if (owner) {
            if (this.#bindingCurrent(owner)) throw new Error("Provider URI is already owned by another document.");
            this.#closeDocument(owner);
        }
        if (foreground) this.#reserve(current.buffer.length, true);
        const binding = this.#session.bindDocument({
            ...info,
            documentId,
            revision: current.revision,
            buffer: current.buffer
        });
        const source = this.#workspace.observeDocument(documentId);
        const entry: DocumentEntry = {
            documentId,
            language: info,
            binding,
            source,
            project: false,
            active: true,
            queued: false,
            stop: () => {},
            users: new Set(),
            diagnostics: new Store<LspDiagnosticState>(emptyDiagnostics, this.#notifications)
        };
        this.#documents.set(documentId, entry);
        this.#uris.set(info.uri, entry);
        entry.stop = source.subscribe(() => {
            this.#mapDiagnostics(entry);
            if (!entry.active || entry.queued) return;
            entry.queued = true;
            void Promise.resolve().then(() => {
                entry.queued = false;
                this.#synchronize(entry);
            });
        });
        return entry;
    }
    #bindingCurrent(entry: DocumentEntry | undefined): boolean {
        return !!entry?.active && entry.source.getSnapshot()?.language === entry.language;
    }
    #live(entry: DocumentEntry): boolean {
        if (!entry.active) return false;
        const current = entry.source.getSnapshot(),
            sent = entry.binding.getSnapshot();
        return (
            current?.language === entry.language && current.revision === sent.revision && current.buffer === sent.buffer
        );
    }
    #synchronize(entry: DocumentEntry, foreground = entry.users.size > 0): void {
        if (!entry.active) return;
        const next = entry.source.getSnapshot();
        if (next?.language !== entry.language) return this.#closeDocument(entry);
        try {
            if (
                next.buffer.length > entry.binding.getSnapshot().buffer.length &&
                !this.#reserve(next.buffer.length, foreground, entry) &&
                entry.project &&
                !foreground
            )
                return this.#closeDocument(entry);
            this.#updateBinding(entry.binding, entry.binding.getSnapshot().revision, next);
        } catch (error) {
            this.#closeDocument(entry);
            this.#report(error);
        }
    }
    #updateBinding(binding: LspDocument, previous: number, next: DocumentSnapshot): void {
        const current = binding.getSnapshot();
        if (current.revision === next.revision && current.buffer === next.buffer) return;
        const change = next.change;
        this.#session[updateBinding](binding, previous, next.revision, next.buffer, (before) =>
            change?.previousRevision === previous
                ? {
                      before,
                      ranges: positionChanges(change.mapping),
                      get edits() {
                          return change.edits;
                      }
                  }
                : undefined
        );
    }
    #closeDocument(entry: DocumentEntry): void {
        if (!entry.active) return;
        entry.active = false;
        this.#expireDiagnostics(entry);
        this.#documents.delete(entry.documentId);
        this.#uris.delete(entry.binding.getSnapshot().uri);
        entry.stop();
        entry.binding.dispose();
        for (const close of [...entry.users]) close();
        this.#releaseLease(entry);
    }
    #releaseLease(entry: DocumentEntry): void {
        const lease = entry.lease;
        delete entry.lease;
        if (lease)
            void Promise.resolve()
                .then(lease.dispose)
                .catch((error) => this.#report(error));
    }
    /** List commands currently advertised by the connected server. */
    commandNames(): readonly string[] {
        return this.#session.commandNames();
    }
    #synchronizeAll(): void {
        for (const entry of [...this.#documents.values()]) this.#synchronize(entry);
    }
    #openConnection(): Promise<void> {
        this.#writable();
        this.#synchronizeAll();
        return this.#session.connect();
    }
    /** Open the transport, negotiate capabilities and synchronize retained documents. */
    async connect(): Promise<Outcome<void>> {
        if (this.#disposed) return stale;
        const generation = this.#disconnectGeneration;
        try {
            await this.#openConnection();
            return this.#disposed || generation !== this.#disconnectGeneration ? stale : completed;
        } catch (error) {
            return this.#disposed || generation !== this.#disconnectGeneration ? stale : failed(error);
        }
    }
    /** Wait until the captured document revisions have reached the transport. */
    flush(): Promise<void> {
        this.#writable();
        this.#followDocuments?.();
        this.#synchronizeAll();
        return this.#session.flush();
    }
    /** Close the connection while retaining local document bindings. */
    disconnect(): void {
        this.#writable();
        this.#disconnectGeneration++;
        this.#session.disconnect();
    }
    /** Reconnect the provider and synchronize its live documents again. */
    async reconnect(): Promise<Outcome<void>> {
        if (this.#disposed) return stale;
        this.disconnect();
        return this.connect();
    }
    /** Ask the server to shut down and close the connection. */
    shutdown(): Promise<void> {
        this.#writable();
        this.#synchronizeAll();
        return this.#session.shutdown();
    }

    async #loadTarget(
        uri: string,
        context: LspTargetContext,
        scopeCurrent: () => boolean
    ): Promise<LspResolvedTarget | undefined> {
        const session = this.#session.getSnapshot();
        const connected = () => {
            const now = this.#session.getSnapshot();
            return (
                scopeCurrent() &&
                now.phase === "ready" &&
                now.epoch === session.epoch &&
                now.registrationVersion(didChangeMethod) === session.registrationVersion(didChangeMethod)
            );
        };
        if (!isLspUri(uri)) invalidType("target URI");
        if (!connected() || context.signal.aborted) throwStaleRequest();
        // A server command gets its edit scope from the host. An open sibling does not extend that scope.
        const open = context.purpose === "edit" && !context.source ? undefined : this.#workspace.documentForUri(uri);
        const source: LspTargetSource | undefined = open
            ? { document: open }
            : await this.#options.resolveTarget?.(uri, context);
        if (!source) return;
        let lease: ResourceLease | undefined,
            released = false;
        const release = () => {
            if (released) return;
            released = true;
            try {
                lease?.dispose();
            } finally {
                try {
                    void Promise.resolve(source.dispose?.()).catch((error) => this.#report(error));
                } catch (error) {
                    this.#report(error);
                }
            }
        };
        try {
            if (!connected() || context.signal.aborted) throwStaleRequest();
            const limit = this.#options.maxDocumentUnits ?? defaultDocumentUnits;
            let doc: DocumentSnapshot;
            if ("document" in source) {
                doc = source.document;
                if (doc.language?.uri !== uri)
                    throw new TypeError("Resolved document does not match the requested URI.");
                if (!isLspIdentityPart(doc.language.languageId)) invalidType("target language ID");
                if (this.#workspace.document(doc.documentId) !== doc) throwStaleRequest();
                if (doc.buffer.length > limit) invalidRange("LSP target size");
                lease = this.#workspace.acquire(doc.documentId);
            } else {
                if (context.purpose === "edit") throw new TypeError("An editable target requires a project document.");
                if (
                    !isLspIdentityPart(source.languageId) ||
                    !(typeof source.text === "string" || source.text instanceof TextBuffer)
                )
                    invalidType("read-only target");
                if (source.text.length > limit) invalidRange("LSP target size");
                const buffer = typeof source.text === "string" ? TextBuffer.from(source.text) : source.text;
                const { documentId } = this.#workspace.createTextResource({
                    title: uri,
                    text: buffer,
                    capabilities: { edit: [], save: false },
                    visibility: "internal",
                    uri,
                    languageId: source.languageId
                });
                lease = this.#workspace.acquire(documentId);
                this.#workspace.release(documentId);
                doc = this.#workspace.document(documentId);
            }
            const { documentId } = doc;
            const documents = this.#workspace.observeDocument(documentId),
                metadata = this.#workspace.resource(documentId).metadata,
                access = metadata.getSnapshot();
            const entry = this.#uris.get(uri);
            if (entry && entry.documentId !== documentId && this.#bindingCurrent(entry)) throwStaleRequest();
            const capture =
                entry && this.#live(entry) ? this.#session.synchronized(entry.binding, didChangeMethod) : undefined;
            const isCurrent = () => {
                const now = metadata.getSnapshot(),
                    owner = this.#uris.get(uri);
                return (
                    !released &&
                    connected() &&
                    documents.getSnapshot() === doc &&
                    now.capabilities === access.capabilities &&
                    (!owner || owner.documentId === documentId) &&
                    (!capture || capture.isCurrent())
                );
            };
            let interrupt: (() => void) | undefined;
            const abort = () => interrupt?.();
            context.signal.addEventListener("abort", abort);
            try {
                const check = () => {
                    if (!isCurrent() || context.signal.aborted) throwStaleRequest();
                };
                const pause = () =>
                    new Promise<void>((resolve) => {
                        const cancel = this.#options.schedule(0, () => {
                            interrupt = undefined;
                            resolve();
                        });
                        interrupt = () => {
                            cancel();
                            resolve();
                        };
                    });
                const index =
                    capture?.index ??
                    (await LspLineIndex.create(doc.buffer, cooperateDuringScan(check, pause, this.#options.now)));
                check();
                const document = Object.freeze({
                    ...doc.language!,
                    documentId: doc.documentId,
                    revision: doc.revision,
                    buffer: doc.buffer
                });
                return Object.freeze({
                    target: Object.freeze({ document, index, version: capture?.version ?? null, isCurrent }),
                    dispose: release
                });
            } finally {
                context.signal.removeEventListener("abort", abort);
            }
        } catch (error) {
            release();
            throw error;
        }
    }

    /** Own a group of requests and document bindings independently of the connection. */
    createScope(): LspWorkspaceScope {
        const {
            getSnapshot,
            subscribe,
            attachDocument,
            setDocuments,
            captureProject,
            flush,
            request,
            onNotification,
            dispose
        } = this[featureScope]();
        return Object.freeze({
            getSnapshot,
            subscribe,
            attachDocument,
            setDocuments,
            captureProject,
            flush,
            request,
            onNotification,
            dispose
        });
    }

    /** @internal */
    [featureScope](): FeatureScope {
        this.#writable();
        if (this.#scopes.size >= (this.#options.maxScopes ?? wireLimits.scopes)) invalidRange("provider scope limit");
        const scope: Scope = { active: true, generation: 0, close: () => {}, interruptions: new Set() },
            documents = new Map<string, LspDocument>();
        const handles = new Map<LspDocument, DocumentEntry>(),
            pending = new Set<{ cancel: () => void }>(),
            stops = new Set<() => void>();
        const documentCalls = new Map<LspDocument, Set<{ cancel: () => void }>>();
        let closedState: LspWorkspaceSnapshot | undefined;
        const writable = () => {
            this.#writable();
            if (!scope.active) throw cancelledRequest();
        };
        const current = (generation: number) => scope.active && scope.generation === generation && !this.#disposed;
        const track = <T, C extends { result: Promise<T>; cancel: () => void }>(call: C): C => {
            const generation = scope.generation;
            let wasCancelled = false;
            const tracked = Object.freeze({
                ...call,
                cancel: () => {
                    wasCancelled = true;
                    call.cancel();
                },
                result: call.result.then((result) => {
                    if (!current(generation) || wasCancelled) throw cancelledRequest();
                    return result;
                })
            });
            pending.add(tracked);
            const remove = () => pending.delete(tracked);
            void tracked.result.then(remove, remove);
            return tracked as C;
        };
        const unwrap = (document: LspDocument) => {
            const entry = handles.get(document);
            if (!scope.active || !entry?.active) throwStaleRequest();
            return entry.binding;
        };
        const scopedCapture = (
            document: LspDocument,
            entry: DocumentEntry,
            value: LspDocumentCapture,
            generation: number
        ): LspDocumentCapture =>
            Object.freeze({
                ...value,
                isBindingCurrent: () =>
                    current(generation) &&
                    handles.has(document) &&
                    this.#bindingCurrent(entry) &&
                    (value.isBindingCurrent?.() ?? value.isCurrent()),
                isCurrent: () => current(generation) && handles.has(document) && this.#live(entry) && value.isCurrent()
            });
        const capture = (
            document: LspDocument,
            method?: Parameters<LspSession["synchronized"]>[1]
        ): LspDocumentCapture | undefined => {
            const entry = handles.get(document);
            if (!scope.active || !entry || !this.#live(entry)) return;
            const value = this.#session.synchronized(unwrap(document), method);
            return value && scopedCapture(document, entry, value, scope.generation);
        };
        const attach = (documentId: DocumentId): LspDocument => {
            writable();
            const entry = this.#document(documentId, true),
                existing = documents.get(documentId);
            if (existing && handles.get(existing) === entry) return existing;
            entry.lease ??= this.#workspace.acquire(documentId);
            let active = true;
            const close = () => {
                if (!active) return;
                active = false;
                for (const call of documentCalls.get(document) ?? []) call.cancel();
                documentCalls.delete(document);
                handles.delete(document);
                documents.delete(documentId);
                entry.users.delete(close);
                if (entry.active && !entry.users.size) {
                    if (entry.project) this.#releaseLease(entry);
                    else this.#closeDocument(entry);
                }
            };
            const document: LspDocument = Object.freeze({ getSnapshot: entry.binding.getSnapshot, dispose: close });
            documents.set(documentId, document);
            handles.set(document, entry);
            entry.users.add(close);
            return document;
        };
        const listen = (stop: () => void) => {
            const release = () => {
                stops.delete(release);
                stop();
            };
            stops.add(release);
            return release;
        };
        const cancel = () => {
            if (!scope.active) return;
            scope.generation++;
            if (this.#command?.scope === scope) this.#endCommand(this.#command, true);
            for (const notify of [...scope.interruptions]) notify();
            for (const call of [...pending]) call.cancel();
        };
        scope.close = () => {
            if (!scope.active) return;
            cancel();
            scope.active = false;
            closedState = Object.freeze({ ...this.getSnapshot(), phase: "disposed", commandAvailable: false });
            for (const stop of [...stops]) stop();
            for (const document of [...documents.values()]) document.dispose();
            this.#scopes.delete(scope);
        };
        this.#scopes.add(scope);
        const state: Observable<LspWorkspaceSnapshot> = Object.freeze<Observable<LspWorkspaceSnapshot>>({
            getSnapshot: () => closedState ?? this.getSnapshot(),
            subscribe: (listener) => {
                writable();
                return listen(this.subscribe(listener));
            }
        });
        const reserve = (applyEdit?: LspRequestHandler): CommandIntent => {
            writable();
            const state = this.#session.getSnapshot();
            if (state.phase !== "ready" || this.#command || this.#abandoned?.epoch === state.epoch)
                throwStaleRequest("Provider command lane requires an available captured intent or fresh connection.");
            const intent: CommandIntent = {
                scope,
                epoch: state.epoch,
                generation: scope.generation,
                registrationGeneration: state.registrationVersion(executeCommandMethod),
                cancelled: false,
                listeners: new Set(),
                applyEdit
            };
            this.#command = intent;
            this.#publishCommand();
            return intent;
        };
        const sendCommand = (intent: CommandIntent, ...args: Parameters<LspSession["requestCommand"]>) => {
            if (intent.reply || !this.#commandCurrent(intent)) throwStaleRequest();
            const reply: CommandReply = { epoch: intent.epoch, received: false };
            intent.reply = reply;
            let waiting = true;
            try {
                const raw = this.#session.requestCommand(...args);
                reply.id = raw.id;
                const call = track({
                    ...raw,
                    cancel: () => {
                        if (waiting) this.#endCommand(intent, true);
                        raw.cancel();
                    }
                });
                const result = call.result
                    .catch((error) => {
                        if (error instanceof RpcError && error.code === rpcCodes.timeout)
                            this.#endCommand(intent, true);
                        throw error;
                    })
                    .finally(() => {
                        waiting = false;
                        this.#endCommand(intent, false, false);
                    });
                return Object.freeze({
                    ...call,
                    result,
                    isCurrent: () => current(intent.generation) && !intent.cancelled && raw.isCurrent()
                });
            } catch (error) {
                this.#endCommand(intent, false);
                throw error;
            }
        };
        const send: WireRequest = (method, params, timeoutMs) => {
            writable();
            if (handles.size) {
                const bindings = Array.from(handles.values(), (entry) => {
                    this.#synchronize(entry);
                    return entry.binding;
                });
                return track(this.#session.request(method, params, timeoutMs, bindings));
            }
            this.#followDocuments?.();
            for (const entry of this.#documents.values()) this.#synchronize(entry);
            return track(this.#session.request(method, params, timeoutMs));
        };
        const api: FeatureScope = Object.freeze<FeatureScope>({
            ...state,
            reportError: (error) => this.#report(error),
            [beginReadRequest]: (interrupted, documents) => {
                writable();
                return readRequest(api, scope.interruptions, interrupted, documents);
            },
            resolveTarget: (uri, context) => {
                writable();
                const generation = scope.generation;
                return this.#loadTarget(uri, context, () => current(generation));
            },
            reserveCommand: (applyEdit) => {
                const intent = reserve(applyEdit);
                return Object.freeze({
                    requestCommand: (...args: Parameters<LspSession["requestCommand"]>) => sendCommand(intent, ...args),
                    isCurrent: () => this.#commandCurrent(intent),
                    dispose: () => {
                        if (this.#command === intent) this.#endCommand(intent, true);
                    }
                });
            },
            attachDocument: attach,
            isDocumentCurrent: (document, snapshot) => {
                const entry = handles.get(document);
                return (
                    scope.active &&
                    !this.#disposed &&
                    !!entry?.active &&
                    entry.binding.getSnapshot() === snapshot &&
                    this.#live(entry)
                );
            },
            observeDiagnostics: (document) => {
                writable();
                unwrap(document);
                const store = handles.get(document)!.diagnostics;
                return Object.freeze<Observable<LspDiagnosticState>>({
                    getSnapshot: store.observable.getSnapshot,
                    subscribe: (listener) => {
                        writable();
                        const stop = store.observable.subscribe(listener);
                        const release = () => {
                            stop();
                            this.#observers.delete(release);
                        };
                        this.#observers.add(release);
                        return listen(release);
                    }
                });
            },
            [bindProject]: (snapshots) => {
                writable();
                const ids = new Set(snapshots.map((snapshot) => snapshot.documentId));
                if (ids.size !== snapshots.length) throw new Error("Provider project repeats a document.");
                const uris = new Set<string>();
                for (const snapshot of snapshots) {
                    const live = this.#workspace.document(snapshot.documentId),
                        info = live.language;
                    if (!sameDocument(live, snapshot)) throwStaleRequest();
                    if (!info || uris.has(info.uri))
                        throw new Error("Provider project has unavailable or repeated URI mappings.");
                    uris.add(info.uri);
                }
                const added: LspDocument[] = [];
                const selected = new Map<string, LspDocument>();
                try {
                    for (const snapshot of snapshots) {
                        const previous = documents.get(snapshot.documentId);
                        const document = attach(snapshot.documentId);
                        selected.set(snapshot.documentId, document);
                        if (previous !== document) added.push(document);
                    }
                } catch (error) {
                    for (const document of added) document.dispose();
                    throw error;
                }
                return selected;
            },
            setDocuments: (snapshots) => {
                const selected = api[bindProject](snapshots);
                for (const [id, document] of documents) if (!selected.has(id)) document.dispose();
                return selected;
            },
            captureProject: (method, selected = documents.values()) => {
                writable();
                return new Map(
                    Array.from(selected, (document) => {
                        const value = capture(document, method);
                        if (!value) throwStaleRequest();
                        return [value.document.uri, value] as const;
                    })
                );
            },
            captureBinding: (document, method) => {
                const entry = handles.get(document);
                if (!scope.active || !entry?.active || !this.#live(entry)) return;
                const value = this.#session.synchronized(entry.binding, method);
                if (!value) return;
                return Object.freeze({
                    document: value.document,
                    getSnapshot: () => {
                        if (
                            !scope.active ||
                            this.#disposed ||
                            handles.get(document) !== entry ||
                            !entry.active ||
                            !value.isBindingCurrent?.()
                        )
                            return;
                        const current = entry.source.getSnapshot();
                        return current?.language === entry.language ? current : undefined;
                    }
                });
            },
            bindDocument: (snapshot) => {
                writable();
                const live = this.#workspace.document(snapshot.documentId as DocumentId),
                    info = live.language;
                if (
                    live.revision !== snapshot.revision ||
                    live.buffer !== snapshot.buffer ||
                    info?.uri !== snapshot.uri ||
                    info.languageId !== snapshot.languageId
                )
                    throwStaleRequest();
                return attach(live.documentId);
            },
            ensureConnected: async () => {
                writable();
                const generation = scope.generation;
                await this.#openConnection();
                if (!current(generation)) throw cancelledRequest();
            },
            cancel,
            dispose: () => {
                if (scope.active && !this.#notifications.deferCleanup(scope.close)) scope.close();
            },
            flush: async (selected) => {
                writable();
                const generation = scope.generation,
                    captured = selected && [...selected];
                if (captured) {
                    const bindings = captured.map((document) => {
                        const entry = handles.get(document);
                        if (!entry) throwStaleRequest();
                        this.#synchronize(entry);
                        return unwrap(document);
                    });
                    await this.#session.flush(bindings);
                } else await this.flush();
                if (!current(generation)) throw cancelledRequest();
                for (const document of captured ?? []) unwrap(document);
            },
            synchronized: capture,
            canRequest: (method, document) =>
                scope.active &&
                this.#bindingCurrent(handles.get(document)) &&
                this.#session.canRequest(method, unwrap(document)),
            featureOptions: (method, document) =>
                scope.active && this.#bindingCurrent(handles.get(document))
                    ? this.#session.featureOptions(method, unwrap(document))
                    : emptyList,
            commandNames: () => (scope.active ? this.commandNames() : emptyList),
            requestDocument: (
                method: Parameters<LspSession["requestDocument"]>[0],
                document: LspDocument,
                params: Parameters<LspSession["requestDocument"]>[2]
            ) => {
                writable();
                const generation = scope.generation,
                    entry = handles.get(document);
                if (!entry) throwStaleRequest();
                this.#synchronize(entry);
                const raw = this.#session.requestDocument(method, unwrap(document), (index, snapshot, captured) =>
                    params(index, snapshot, scopedCapture(document, entry, captured, generation))
                );
                const call = track({
                    ...raw,
                    result: raw.result.then((value) => {
                        if (!handles.has(document) || !this.#live(entry)) throwStaleRequest();
                        return value;
                    })
                });
                const calls = documentCalls.get(document) ?? new Set();
                documentCalls.set(document, calls);
                calls.add(call);
                const settled = () => {
                    calls.delete(call);
                    if (!calls.size) documentCalls.delete(document);
                };
                void call.result.then(settled, settled);
                return call;
            },
            [rawRequest]: send,
            request: customRequest(send, state.getSnapshot, () => (scope.active ? scope.generation : undefined)),
            notify: (method, params) => {
                writable();
                this.#session.notify(method, params);
            },
            onRequest: (method, handler) => {
                writable();
                if (method === applyEditMethod) throw new TypeError("Reserve the command to handle workspace edits.");
                const receive = scopeRequestHandler(handler, scope, current, (error) => this.#report(error));
                return listen(this.#session.onRequest(method, receive));
            },
            onNotification: (method, handler) => {
                writable();
                return listen(
                    this.#session.onNotification(method, (value, epoch) => {
                        if (scope.active) return handler(value, epoch);
                    })
                );
            },
            requestCommand: (...args: Parameters<LspSession["requestCommand"]>) => sendCommand(reserve(), ...args),
            metrics: () => this.#session.metrics()
        });
        return api;
    }
    /** Read diagnostic counters on demand. */
    metrics(): LspWorkspaceMetrics {
        return Object.freeze({
            disposed: this.#disposed,
            scopes: this.#scopes.size,
            documents: this.#documents.size,
            documentParticipants: [...this.#documents.values()].reduce((sum, entry) => sum + entry.users.size, 0),
            commandQuarantined: this.getSnapshot().commandRequiresReconnect,
            protocol: this.#session.metrics()
        });
    }
    dispose(): void {
        if (this.#disposed || this.#notifications.deferCleanup(() => this.dispose())) return;
        this.#disposed = true;
        for (const scope of [...this.#scopes]) scope.close();
        for (const entry of [...this.#documents.values()]) this.#closeDocument(entry);
        this.#stopApply?.();
        this.#stopDiagnostics?.();
        this.#session.dispose();
        this.#stopState();
        this.#deliver();
        this.#store.close("Provider");
        for (const stop of [...this.#observers]) stop();
    }
}
