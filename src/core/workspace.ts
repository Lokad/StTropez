import type { ComparisonBaseline } from "./comparison.ts";
import { readOnlyRefusal, done, refused, stale, type Outcome } from "./outcome.ts";
import { throwError, throwDisposed, invalidType, invalidRange, isNonNegativeInteger } from "./bounds.ts";
import type { TextEdit } from "./changes.ts";
import { compactDocumentEdit, replacementSpan, textDifference } from "./changes.ts";
import { documentChange } from "./document-change.ts";
import { stageTextTransaction, type StagedText, type TextTransaction } from "./text-transaction.ts";
import { TextBuffer } from "./text-buffer.ts";
import type { PositionMapping } from "./positions.ts";
import { replacementMap } from "./positions.ts";
import { TextHistory, validateHistoryGroup } from "./history.ts";
import type { EditKind, HistoryChange, HistoryOptions, HistorySnapshot, Selection } from "./history.ts";
import { createSelectionSet, documentViewMapping, sameSelectionSet } from "./selections.ts";
import type { DocumentViewMapping, SelectionSet } from "./selections.ts";
import { NotificationScope, Store } from "./observable.ts";
import type { AfterDelivery, Observable, ObservableListener } from "./observable.ts";
import { collapseFoldRegions, createFoldRegions, foldingSnapshot, projectFolds,
    revealIndexRange, revealIndexSelection, snapshotFromIndex } from "./folding.ts";
import { lineContentEnd } from "./newlines.ts";
import type { DocumentFolding, FoldIndex, FoldRegion, FoldingSnapshot, FoldVersion } from "./folding.ts";
export type DocumentId = string & { readonly documentId: unique symbol };
export type ViewId = string & { readonly viewId: unique symbol };

/** Persistent host key for a resource, scoped by project and variant. */
export interface ResourceKey {
    readonly scope: string;
    readonly resource: string;
    readonly variant: string;
}
export type EditOrigin = "human" | "agent" | "host";
/** Edit origins allowed to change the document and permission to save its text. */
export interface Capabilities {
    readonly edit: readonly EditOrigin[];
    readonly save: boolean;
}
export type ResourceVisibility = "workspace" | "internal";
export interface DocumentLanguage {
    readonly uri: string;
    readonly languageId: string;
}
/** Omit text to open a loading document. Passing a TextBuffer retains its immutable contents directly. */
export type TextResourceOptions = Readonly<{
    /** Display name for this resource. */
    title: string;
    /** Stable resource key supplied by the host or allocated by the workspace. */
    key?: ResourceKey;
    /** URI used when binding the document to a language provider. */
    uri?: string;
    /** Language identifier sent when opening the document with a provider. */
    languageId?: string;
    /** Choose whether the resource appears in the workspace’s visible collection. */
    visibility?: ResourceVisibility;
    /** Initial edit and save permissions for the resource. */
    capabilities?: Capabilities | undefined;
}> & (Readonly<{
    /** Supply the initial text to create a ready resource, or omit it to begin loading. */
    text: string | TextBuffer;
    /** Storage version associated with the initial text. */
    serverVersion?: string | null | undefined }>
    | Readonly<{
        /** Leave the text absent until a load succeeds. */
        text?: never;
        /** A loading resource acquires its storage version with its text. */
        serverVersion?: undefined }>);
/** Loading, permission, dirty and save state available without reading the document text. */
export interface ResourceMetadata {
    readonly documentId: DocumentId;
    readonly key: ResourceKey;
    readonly title: string;
    readonly visibility: ResourceVisibility;
    readonly state: "loading" | "ready" | "failed" | "released";
    readonly dirty: boolean;
    readonly inputPending: boolean;
    readonly serverVersion: string | null;
    readonly capabilities: Capabilities;
    readonly saveStatus: "idle" | "saving" | "failed" | "conflict";
    readonly failure: string | null;
}
export type ResourceSnapshot = Readonly<{ revision: number; metadata: ResourceMetadata }> &
    (Readonly<{ state: "ready"; text: () => string }> | Readonly<{ state: "loading" | "failed" | "released" }>);
/** Observe one resource from its creation through release, including periods when its text is unavailable. */
export interface TextResourceHandle extends Observable<ResourceSnapshot> {
    /** Identify the captured document within its owning workspace. */
    readonly documentId: DocumentId;
    /** Observe permissions, loading, saving and dirty state without reading the text. */
    readonly metadata: Observable<ResourceMetadata>;
}
export interface LoadedResource {
    readonly text: string;
    readonly serverVersion?: string | null;
}
/** An immutable buffer and its local revision. Keep them together across asynchronous work. */
export interface DocumentSnapshot {
    readonly documentId: DocumentId;
    readonly key: ResourceKey;
    readonly title: string;
    readonly buffer: TextBuffer;
    readonly text: () => string;
    readonly revision: number;
    readonly language: DocumentLanguage | null;
    readonly change: DocumentChange | null;
}
/** The edits and position mapping between two revisions of one document. */
export interface DocumentChange extends DocumentViewMapping {
    readonly previousRevision: number;
    readonly revision: number;
    readonly transactionId: number;
    readonly origin: EditOrigin;
    readonly source?: string;
    readonly kind: EditKind | "undo" | "redo";
    readonly mapping: PositionMapping;
    readonly edits: readonly TextEdit[];
}
export interface DocumentViewSnapshot {
    readonly documentId: DocumentId;
    readonly revision: number;
    readonly selection: Selection;
    readonly selectionSet: SelectionSet;
}
/** A retained selection and fold state that can outlive the editor mounted on it. */
export interface DocumentView extends Observable<DocumentViewSnapshot> {
    /** Stable identity of this view, including when its editor is remounted. */
    readonly id: ViewId;
    /** Identify the captured document within its owning workspace. */
    readonly documentId: DocumentId;
    /** Observe and update fold regions for this view. */
    readonly folding: DocumentFolding;
    /** Replace the primary selection at the expected document revision. */
    readonly setSelection: (request: Readonly<{ expectedRevision: number; selection: Selection }>) => boolean;
    /** Replace the selection ranges and primary range at the expected revision. */
    readonly setSelections: (request: Readonly<{ expectedRevision: number; ranges: readonly Selection[]; primary?: number }>) => boolean;
    /** Release this handle and its owned resources. */
    readonly dispose: () => void;
}
export interface WorkspaceSnapshot {
    readonly revision: number;
    readonly resources: readonly ResourceMetadata[];
    readonly documents: readonly DocumentSnapshot[];
}
/** Keeps a document in its workspace until the lease is disposed. */
export interface ResourceLease {
    /** Identify the captured document within its owning workspace. */
    readonly documentId: DocumentId;
    /** Indicates whether this lease still retains the document. */
    readonly active: () => boolean;
    /** Release this handle and its owned resources. */
    readonly dispose: () => void;
}
/** Accept or reject the result of one load while it owns the resource. */
export interface ResourceLoad {
    /** Install the loaded text if this load still owns the resource. */
    readonly accept: (loaded: LoadedResource) => boolean;
    /** Report a load failure if this request is still current. */
    readonly fail: (message: string) => boolean;
    /** Release this handle and its owned resources. */
    readonly dispose: () => void;
}
/** Captured text, revision and expected storage version supplied to a host write. */
export interface SaveSubmission {
    readonly id: string;
    readonly documentId: DocumentId;
    readonly key: ResourceKey;
    readonly revision: number;
    readonly text: string;
    readonly expectedServerVersion: string | null;
}
/** Remote version and local revision explicitly reviewed before retrying a conflict. */
export interface SaveReview {
    readonly revision: number;
    readonly serverVersion: string | null;
}
export interface SaveReceipt {
    readonly submission: SaveSubmission;
    readonly savedValue: string;
    readonly serverVersion: string;
    readonly canonicalApplied: boolean;
}
export type SaveResponse = Readonly<{ kind: "saved"; serverVersion: string; canonical?: string; applyCanonical?: boolean }
    | { kind: "conflict"; serverVersion: string }
    | { kind: "unknown"; serverVersion: string; storedValue: string }>;
type SaveFailure = Readonly<{ kind: "failed"; error: unknown }>;
type Abandoned = Readonly<{ kind: "abandoned" }>;
export type SaveResult = Readonly<{ kind: "saved"; receipt: SaveReceipt } | { kind: "conflict"; serverVersion: string }>;
export type SaveWriter = (submission: SaveSubmission) => SaveResponse | Promise<SaveResponse>;
export type SaveSettlement = SaveResponse | Readonly<{ kind: "failed"; error: unknown } | { kind: "abandoned" }>;
export type SaveRefusal = "not-ready" | "save-denied" | "input-pending";
export type SaveCapture<T> = Exclude<Outcome<T, SaveRefusal>, { status: "failed" }>;
/** One captured write. Call run for storage I/O or settle with the outcome of an externally sequenced write. */
export interface SaveTicket {
    /** Identify the captured document within its owning workspace. */
    readonly documentId: DocumentId;
    /** Local document revision at capture time. */
    readonly revision: number;
    /** Working text captured by this write. */
    readonly text: string;
    /** Wait for earlier writes, call storage with the captured text and settle the response. */
    readonly run: (write: SaveWriter) => Promise<SaveResult>;
    /** Acknowledge this reservation after an externally sequenced write. */
    readonly settle: (response: SaveSettlement) => Promise<SaveResult | Extract<SaveSettlement, { kind: "failed" | "abandoned" }>>;
}

const saveGroup = Symbol.for("sttropez.saveGroup");
type GroupTicket = SaveTicket & { readonly [saveGroup]: (documentId: DocumentId) => void };
function requireSavePermission(metadata: ResourceMetadata): void {
    if (!metadata.capabilities.save) throwError("Save permission has changed.");
}
/** Write a group from captureSaves after earlier reservations on every participating document have settled. */
export async function runSaveBatch(tickets: readonly SaveTicket[],
    write: (submissions: readonly SaveSubmission[]) => ReadonlyMap<SaveSubmission, SaveResponse>
        | Promise<ReadonlyMap<SaveSubmission, SaveResponse>>): Promise<readonly (SaveResult | Extract<SaveSettlement, { kind: "failed" }>)[]> {
    const group = [...tickets] as GroupTicket[];
    if (new Set(group).size !== group.length
        || group.some(ticket => ticket[saveGroup] !== group[0]![saveGroup]))
        throwError("Pass distinct tickets from the same captureSaves call.");
    const submissions: SaveSubmission[] = [];
    async function submit() {
        for (const ticket of group) ticket[saveGroup](ticket.documentId);
        const replies = new Map(await write(Object.freeze(submissions)));
        const expected = new Set(submissions);
        for (const key of replies.keys()) if (!expected.has(key)) invalidType("save batch reply");
        return replies;
    }
    if (!group.length) {
        await submit();
        return Object.freeze([]);
    }
    let resolve!: (value: ReturnType<typeof submit>) => void;
    let reject!: (error: unknown) => void;
    const replies = new Promise<ReadonlyMap<SaveSubmission, SaveResponse>>((yes, no) => { resolve = yes; reject = no; });
    // Permission may expire before any ticket reaches storage.
    void replies.catch(() => {});
    let ready = 0;
    return Object.freeze(await Promise.all(group.map((ticket, index) => ticket.run(async submission => {
        submissions[index] = submission;
        if (++ready === group.length) resolve(submit());
        return (await replies).get(submission) ?? invalidType("save batch reply");
    }).catch((error: unknown) => {
        reject(error);
        return Object.freeze({ kind: "failed" as const, error });
    }))));
}
export interface TextTransactionOptions {
    /** Identify the editing authority used for permission checks. */
    readonly origin: EditOrigin;
    /** Optional host tag carried by the published change. */
    readonly source?: string;
    /** View whose selection participates in the transaction. */
    readonly view?: DocumentView;
    /** Choose how the transaction participates in undo history. */
    readonly history?: "record" | "reset";
    /** Classify the change for history and observers. */
    readonly kind?: EditKind;
    /** Identify changes that may share an undo group. */
    readonly group?: string;
}
export interface EditRequest extends TextTransactionOptions {
    readonly documentId: DocumentId;
    readonly expectedRevision: number;
    readonly edits: readonly TextEdit[];
    readonly selection?: Selection;
    readonly selectionSet?: SelectionSet;
}
/** Range edits or replacement text for a captured revision of one document. */
export type DocumentEditRequest = EditRequest | (Omit<EditRequest, "edits"> & Readonly<{ text: string | TextBuffer; edits?: never }>);
export type EditReason = "missing-document" | "not-ready" | "read-only" | "input-pending" | "history-empty" | "history-blocked";
export type EditOutcome<T> = Exclude<Outcome<T, EditReason>, { status: "failed" }>;
type EditRefusal = Exclude<EditOutcome<never>, { status: "done" }>;
/** Success carries the current revision and whether the text changed. */
export type TextWriteResult = EditOutcome<Readonly<{ changed: boolean; revision: number }>>;
/** Success carries the resulting document revision. */
export type EditResult = EditOutcome<number>;
/** Success carries one resulting revision per document, in request order. */
export type BatchEditResult = EditOutcome<readonly Readonly<{ documentId: DocumentId; revision: number }>[]>;
export interface HistoryRequest {
    readonly documentId: DocumentId;
    readonly expectedRevision: number;
    readonly origin?: EditOrigin;
    readonly source?: string;
}
/** History limits and the handler for errors thrown by observable listeners. */
export interface WorkspaceOptions {
    /** Receive exceptions raised during notification delivery. */
    readonly onListenerError?: (error: unknown) => void;
    /** Set the limits for retained undo history. */
    readonly history?: HistoryOptions;
}

function singleRevision(result: BatchEditResult): EditResult {
    return result.status === "done" ? done(result.value[0]!.revision) : result;
}
function writeRevision(expected: number | "latest", current: number): number {
    if (expected === "latest") return current;
    if (!isNonNegativeInteger(expected)) invalidRange("expectedRevision");
    return expected;
}
function replaceDocumentBuffer(before: TextBuffer, text: string | TextBuffer) {
    if (typeof text === "string") return before.apply(compactDocumentEdit(before, [{ from: 0, to: before.length, insert: text }]));
    if (!(text instanceof TextBuffer)) invalidType("document text");
    const span = replacementSpan(before, text), changedUnits = span.to - span.from + span.insertedLength;
    return { buffer: changedUnits ? text : before, mapping: replacementMap(before.length, span), changedUnits };
}

export interface PendingInput {
    readonly view: DocumentView;
    readonly edit: (request: EditRequest) => EditResult;
    readonly dispose: () => void;
}
type ViewRecord = { handle: DocumentView; state: Store<DocumentViewSnapshot>; folds: Store<FoldingSnapshot>; mounted?: boolean;
    deleted?: WeakMap<PositionMapping, readonly FoldRegion[]> };
type PreparedView = Readonly<{ view: ViewRecord; state: DocumentViewSnapshot; folds: FoldingSnapshot }>;
type PreparedText = Readonly<{ record: ResourceRecord; buffer: TextBuffer; mapping: PositionMapping; parts?: HistoryChange["parts"];
    wholeText?: boolean | undefined; state: ResourceSnapshot; views: readonly PreparedView[]; viewMapping: DocumentViewMapping }>;
function historyChange(text: PreparedText, units: number, initiatingView: string | null = null): HistoryChange {
    const selections = text.views.map(({ view, state }) => ({
        viewId: view.handle.id, before: view.state.get().selectionSet, after: state.selectionSet,
    }));
    return { documentId: text.record.handle.documentId, before: text.record.buffer!, after: text.buffer,
        mapping: text.mapping, parts: text.parts, wholeText: text.wholeText, units, initiatingView, selections };
}
type ResourceRecord = {
    handle: TextResourceHandle; language: DocumentLanguage | null;
    state: Store<ResourceSnapshot>; metadata: Store<ResourceMetadata>;
    document: Store<DocumentSnapshot | undefined>;
    buffer: TextBuffer | null; saved: ComparisonBaseline | null; change: DocumentChange | null; history: Store<HistorySnapshot>;
    views: Map<ViewId, ViewRecord>; input?: PendingInput; loading?: ResourceLease; beforeLoad?: ResourceSnapshot;
    leases: Set<symbol>; discardOnRelease?: boolean; releaseQueued?: boolean;
    saveReservations: number; reloadReservations: number; saveTail?: Promise<void>;
};
const defaultCapabilities: Capabilities = { edit: ["human", "agent", "host"], save: true };
function capabilities(value: Capabilities): Capabilities {
    return Object.freeze({ edit: Object.freeze([...new Set(value.edit)]), save: value.save });
}
function sameMetadata(a: ResourceMetadata, b: ResourceMetadata): boolean {
    return (Object.keys(a) as (keyof ResourceMetadata)[]).every(key => a[key] === b[key]);
}
function documentLanguage(value: Readonly<{ uri?: string; languageId?: string }> | null | undefined): DocumentLanguage | null {
    if (value == null) return null;
    const { uri, languageId } = value;
    if (typeof uri !== "string" || !uri || typeof languageId !== "string" || !languageId) invalidType("document language");
    return Object.freeze({ uri, languageId });
}
/** Tuple encoding preserves exact string components, including delimiters and empty values. */
function resourceKeyIdentity(key: ResourceKey): string { return JSON.stringify([key.scope, key.resource, key.variant]); }
function savedBaseline(buffer: TextBuffer, version: string | null): ComparisonBaseline {
    return Object.freeze({ buffer, version });
}
function readySnapshot(metadata: ResourceMetadata, revision: number, buffer: TextBuffer): ResourceSnapshot {
    let exported: string | undefined;
    return Object.freeze({ state: "ready", revision, metadata, text: () => exported ??= buffer.text() });
}
/** Metadata changes retain the captured value reader and its optional cached export. */
function withMetadata(state: ResourceSnapshot, metadata: ResourceMetadata): ResourceSnapshot {
    return Object.freeze(state.metadata === metadata ? state : { ...state, metadata });
}
function viewSnapshot(documentId: DocumentId, revision: number, selectionSet: SelectionSet): DocumentViewSnapshot {
    return Object.freeze({ documentId, revision, selection: selectionSet.ranges[selectionSet.primary]!, selectionSet });
}

// Independent module instances can coexist in one host. Each workspace then allocates its own local ids.
const moduleId = Math.random().toString(36).slice(2);
let nextWorkspace = 0;

/** Framework-free resource ownership and versioned transactions. All I/O is supplied by a host. */
export class Workspace {
    readonly #idPrefix = moduleId + "-" + ++nextWorkspace;
    #nextId = 0;
    #nextAttachmentId = 0;
    #nextTransaction = 0;
    readonly #history: TextHistory;
    readonly #scope: NotificationScope;
    readonly #records = new Map<DocumentId, ResourceRecord>();
    readonly #resourceKeys = new Set<string>();
    readonly #state: Store<number>;
    #snapshot: WorkspaceSnapshot | undefined;
    /** Read the latest published state synchronously. */
    readonly getSnapshot: () => WorkspaceSnapshot;
    /** Register a state listener and return the function that removes it. */
    readonly subscribe: (listener: ObservableListener) => () => void;

    constructor(options: WorkspaceOptions = {}) {
        this.#history = new TextHistory(options.history);
        this.#scope = new NotificationScope(options.onListenerError);
        this.#state = new Store(0, this.#scope);
        this.getSnapshot = () => {
            if (!this.#snapshot) {
                const resources: ResourceMetadata[] = [], documents: DocumentSnapshot[] = [];
                for (const record of this.#records.values()) {
                    const metadata = record.metadata.get(); if (metadata.visibility === "internal") continue;
                    resources.push(metadata); const document = record.document.get(); if (document) documents.push(document);
                }
                this.#snapshot = Object.freeze({ revision: this.#state.get(),
                    resources: Object.freeze(resources), documents: Object.freeze(documents) });
            }
            return this.#snapshot;
        };
        this.subscribe = this.#state.observable.subscribe;
    }

    /** Deliver changes together after the action returns. Writes preceding an exception remain committed. */
    batch(action: () => void): void { this.#scope.batch(action); }

    /** @internal Controller notifications share this workspace's write guard, with their own listeners/error policy. */
    createNotificationScope(onListenerError?: (error: unknown) => void): NotificationScope {
        return new NotificationScope(onListenerError, this.#scope);
    }

    /** @internal Allocate an opaque numeric identity shared by attachments to this workspace. */
    allocateIdentity(): number { return ++this.#nextAttachmentId; }

    /** Create a loading or ready document. An omitted key allocates a distinct resource even for a repeated title. */
    createTextResource(options: TextResourceOptions): TextResourceHandle {
        this.#scope.assertWritable();
        const { title, text: value, visibility = "workspace" } = options;
        if (typeof title !== "string") invalidType("resource title");
        let key = options.key;
        if (key === undefined) {
            do { key = { scope: "", resource: title, variant: String(++this.#nextId) }; }
            while (this.#resourceKeys.has(resourceKeyIdentity(key)));
        }
        key = Object.freeze({ ...key });
        const identity = resourceKeyIdentity(key);
        if (this.#resourceKeys.has(identity)) throwError("Resource already exists in this workspace.");
        if (value !== undefined && typeof value !== "string" && !(value instanceof TextBuffer)) {
            invalidType("document text");
        }
        const buffer = typeof value === "string" ? TextBuffer.from(value) : value ?? null;
        const id = `${this.#idPrefix}-resource-${++this.#nextId}` as DocumentId;
        const metadata = Object.freeze({ documentId: id, key, title, visibility, dirty: false, inputPending: false, failure: null,
            state: buffer ? "ready" as const : "loading" as const, serverVersion: options.serverVersion ?? null,
            capabilities: capabilities(options.capabilities ?? defaultCapabilities), saveStatus: "idle" as const });
        const state = new Store<ResourceSnapshot>(buffer ? readySnapshot(metadata, 0, buffer)
            : Object.freeze({ metadata, state: "loading", revision: 0 }), this.#scope);
        const meta = new Store(metadata, this.#scope);
        const handle = Object.freeze({ ...state.observable, documentId: id, metadata: meta.observable });
        const record: ResourceRecord = { handle, state, metadata: meta, language: documentLanguage(options.uri !== undefined || options.languageId !== undefined ? options : null),
            document: new Store<DocumentSnapshot | undefined>(undefined, this.#scope),
            buffer, saved: buffer && savedBaseline(buffer, metadata.serverVersion), change: null, history: new Store<HistorySnapshot>(this.#history.snapshot(id), this.#scope),
            views: new Map(), leases: new Set(), saveReservations: 0, reloadReservations: 0 };
        this.#records.set(id, record);
        this.#resourceKeys.add(identity);
        const changed = new Set<Store<unknown>>();
        this.#projectDocument(record, changed);
        this.#publish(changed);
        return handle;
    }
    /** Look up the observable resource by document ID. */
    resource(documentId: DocumentId): TextResourceHandle { return this.#requireDocument(documentId).handle; }
    /** Read diagnostic counters on demand. */
    metrics(): Readonly<{ documents: number; views: number; leases: number; subscriptions: number;
        history: Readonly<{ groups: number; changes: number; changedUnits: number }> }> {
        let views = 0, leases = 0;
        for (const record of this.#records.values()) {
            views += record.views.size;
            leases += record.leases.size;
        }
        return Object.freeze({ documents: this.#records.size, views, leases: leases + views,
            history: this.#history.metrics(), subscriptions: this.#scope.subscriptionCount() });
    }
    #requireDocument(documentId: DocumentId): ResourceRecord {
        const record = this.#records.get(documentId);
        if (!record) throwError("Unknown document. Use a live document id from this workspace.");
        return record;
    }
    /** Find the workspace document bound to the given URI. */
    documentForUri(uri: string): DocumentSnapshot | undefined {
        let found: DocumentSnapshot | undefined;
        for (const record of this.#records.values()) {
            const document = record.document.get();
            if (!document?.language || document.language.uri !== uri || record.metadata.get().visibility !== "workspace") continue;
            if (found) return undefined;
            found = document;
        }
        return found;
    }
    /** Last loaded, adopted or acknowledged text, including a canonical save that preserved the working buffer. */
    savedBaseline(documentId: DocumentId): ComparisonBaseline {
        const saved = this.#requireDocument(documentId).saved;
        if (!saved) throwError("Document has no saved text.");
        return saved;
    }
    /** Read the current ready document and its revision. */
    document(documentId: DocumentId): DocumentSnapshot {
        const document = this.#requireDocument(documentId).document.get();
        if (!document) throwError("Wait for the resource to be ready before reading the document.");
        return document;
    }
    /** Observe the current document snapshot, including its removal. */
    observeDocument(documentId: DocumentId): Observable<DocumentSnapshot | undefined> {
        return this.#requireDocument(documentId).document.observable;
    }
    /** Listen for committed changes to one document. */
    onDocumentChange(documentId: DocumentId, listener: (change: DocumentChange, afterDelivery: AfterDelivery) => void,
        onRelease?: (afterDelivery: AfterDelivery) => void): () => void {
        const record = this.#requireDocument(documentId);
        let revision = record.document.get()?.revision;
        const stop = record.document.subscribeChanges((document, afterDelivery) => {
            if (!document || document.revision === revision) return;
            revision = document.revision;
            if (document.change) listener(document.change, afterDelivery);
        });
        if (!onRelease) return stop;
        const stopRelease = record.metadata.subscribeChanges((metadata, afterDelivery) => {
            if (metadata.state === "released") onRelease(afterDelivery);
        });
        return () => {
            stop();
            stopRelease();
        };
    }
    /** Observe undo and redo availability for the specified document. */
    observeHistory(documentId: DocumentId): Observable<HistorySnapshot> { return this.#requireDocument(documentId).history.observable; }
    /** Check whether the view is live and belongs to this workspace. */
    ownsDocumentView(view: DocumentView): boolean {
        return this.#records.get(view.documentId)?.views.get(view.id)?.handle === view;
    }
    /** @internal Input captures belong to their issuing pane, including a comparison's working pane. */
    viewInputPending(view: DocumentView): boolean {
        return this.#records.get(view.documentId)?.input?.view === view;
    }
    /** @internal Hold external writes until the captured human input commits or is cancelled. */
    beginInput(view: DocumentView): PendingInput | undefined {
        this.#scope.assertWritable();
        const record = this.#requireDocument(view.documentId);
        if (record.views.get(view.id)?.handle !== view) throwDisposed("View");
        if (record.input) return;
        const input: PendingInput = {
            view,
            edit: request => record.input === input && request.view === view && request.documentId === view.documentId
                ? singleRevision(this.#applyDocuments([request], undefined, input)) : stale,
            dispose: () => {
                if (record.input !== input || this.#scope.deferCleanup(input.dispose)) return;
                delete record.input;
                this.#updateMetadata(record, { inputPending: false });
            },
        };
        record.input = input;
        this.#updateMetadata(record, { inputPending: true });
        return input;
    }
    /** @internal Validate a retained view before acquiring a lease or mounting a pane. */
    requireView(documentId: DocumentId, view: DocumentView): void {
        if (view.documentId !== documentId) throwError("Mount the view with its own document id.");
        if (!this.ownsDocumentView(view)) throwError("View is disposed. Create a new view.");
    }
    /** @internal A retained view can have one mounted selection and scroll owner. */
    claimView(documentId: DocumentId, view: DocumentView): () => void {
        this.requireView(documentId, view);
        const record = this.#records.get(documentId)!.views.get(view.id)!;
        if (record.mounted) throwError("This view is already mounted. Dispose its editor or create another view.");
        record.mounted = true;
        return () => { record.mounted = false; };
    }
    /** Retain independent selection and folding state for one document. */
    createDocumentView(documentId: DocumentId, initial: Selection | SelectionSet = { anchor: 0, head: 0 }): DocumentView {
        // View registration, like subscribing, may occur during host view attachment in a delivery.
        const document = this.document(documentId), record = this.#records.get(documentId)!;
        const selections = "ranges" in initial ? createSelectionSet(document.buffer.length, initial.ranges, initial.primary) : createSelectionSet(document.buffer.length, [initial]);
        const state = new Store<DocumentViewSnapshot>(viewSnapshot(documentId, document.revision, selections), this.#scope);
        const folds = new Store<FoldingSnapshot>(foldingSnapshot(document.buffer, document.revision, 0), this.#scope);
        const viewId = `${this.#idPrefix}-view-${++this.#nextId}` as ViewId;
        const foldTarget = (expected: FoldVersion) => record.views.has(viewId) && record.state.get().state === "ready" && expected !== null && typeof expected === "object"
            && record.state.get().revision === expected.revision && folds.get().generation === expected.generation;
        const setFoldRegions = (regions: FoldingSnapshot["regions"], moveHiddenCarets = false): boolean => {
            const previous = folds.get(); if (regions === previous.regions) return true;
            this.#scope.assertWritable();
            const next = foldingSnapshot(record.buffer!, previous.revision, previous.generation + 1, regions);
            const projectionChanged = !previous.index.sameProjection(next.index);
            const changed = new Set<Store<unknown>>();
            if (moveHiddenCarets && projectionChanged) {
                const selected = state.get().selectionSet, buffer = record.buffer!;
                let moved = false;
                const ranges = selected.ranges.map(range => {
                    if (range.anchor !== range.head) return range;
                    const line = buffer.lineAt(range.head), hidden = next.index.hiddenBy(line);
                    if (!hidden || previous.index.hiddenBy(line)?.id === hidden.id) return range;
                    const head = lineContentEnd(buffer, hidden.lineFrom);
                    moved = true;
                    return { anchor: head, head, anchorAffinity: "before" as const, headAffinity: "before" as const };
                });
                if (moved) state.set(viewSnapshot(documentId, previous.revision, createSelectionSet(buffer.length, ranges, selected.primary)), changed);
            }
            if (projectionChanged) this.#history.seal(documentId);
            folds.set(next, changed);
            this.#scope.deliver([...changed]);
            return true;
        };
        const folding: DocumentFolding = Object.freeze<DocumentFolding>({ ...folds.observable,
            setRanges: (expected, ranges) => foldTarget(expected) && setFoldRegions(createFoldRegions(record.buffer!, ranges, folds.get().regions)),
            setCollapsed: (expected, ids, collapsed, options) => {
                if (!foldTarget(expected)) return false;
                const regions = collapseFoldRegions(folds.get().regions, ids, collapsed);
                return !!regions && setFoldRegions(regions, collapsed && options?.moveHiddenCarets === true);
            },
            reveal: (expected, from, to) => {
                if (!foldTarget(expected)) return false;
                const index = folds.get().index, next = revealIndexRange(record.buffer!, index, from, to);
                return next === index || setFoldRegions(next.regions);
            },
            revealSelection: expected => {
                if (!foldTarget(expected)) return false;
                const index = folds.get().index, next = revealIndexSelection(record.buffer!, index, state.get().selectionSet);
                return next === index || setFoldRegions(next.regions);
            } });
        const setSelections: DocumentView["setSelections"] = ({ expectedRevision, ranges, primary = 0 }) => {
            if (!record.views.has(viewId) || record.state.get().state !== "ready" || record.state.get().revision !== expectedRevision) return false;
            const next = createSelectionSet(record.buffer!.length, ranges, primary), previous = state.get();
            const priorFolds = folds.get(), revealed = revealIndexSelection(record.buffer!, priorFolds.index, next);
            if (sameSelectionSet(next, previous.selectionSet) && revealed === priorFolds.index) return true;
            this.#scope.assertWritable(); this.#history.seal(documentId);
            const changed = new Set<Store<unknown>>();
            if (revealed !== priorFolds.index) folds.set(snapshotFromIndex(expectedRevision, priorFolds.generation + 1, revealed), changed);
            if (!sameSelectionSet(next, previous.selectionSet)) state.set(viewSnapshot(documentId, previous.revision, next), changed);
            this.#scope.deliver([...changed]); return true;
        };
        const handle: DocumentView = Object.freeze<DocumentView>({ ...state.observable, id: viewId, documentId, folding,
            setSelection: ({ expectedRevision, selection }) => setSelections({ expectedRevision, ranges: [selection] }), setSelections,
            dispose: () => {
                if (this.#scope.deferCleanup(handle.dispose) || !record.views.delete(viewId)) return;
                if (record.input?.view === handle) record.input.dispose();
                this.#scope.deliver([state]);
                state.close("View", true);
                folds.close("View");
                this.#scheduleRelease(record);
            } });
        record.views.set(viewId, { handle, state, folds });
        return handle;
    }
    /** Apply edits to the captured document revision. */
    edit(request: EditRequest): EditResult {
        return singleRevision(this.editDocuments([request]));
    }
    /** Replace the working text using the supplied revision and history policy. */
    replaceText(documentId: DocumentId, text: string | TextBuffer, options: TextTransactionOptions & Readonly<{ expectedRevision: number | "latest" }>): TextWriteResult {
        const record = this.#records.get(documentId);
        if (!record) return refused("missing-document");
        const expectedRevision = writeRevision(options.expectedRevision, record.state.get().revision);
        const result = this.editDocuments([{ ...options, documentId, expectedRevision, text }]);
        if (result.status !== "done") return result;
        const revision = result.value[0]!.revision;
        return done(Object.freeze({ changed: revision !== expectedRevision, revision }));
    }
    /** Validate and commit a group of edits atomically. */
    transact(documentId: DocumentId, action: (tx: TextTransaction) => void, options: TextTransactionOptions & Readonly<{ expectedRevision: number }>): EditResult {
        if (typeof action !== "function") invalidType("transaction callback");
        return singleRevision(this.#applyDocuments([{ ...options, documentId, edits: [] }], action));
    }
    /** Validate every document, permission, view and range before changing any observable. */
    editDocuments(requests: readonly DocumentEditRequest[]): BatchEditResult {
        return this.#applyDocuments(requests);
    }
    #applyDocuments(requests: readonly DocumentEditRequest[], action?: (tx: TextTransaction) => void, input?: PendingInput): BatchEditResult {
        this.#scope.assertWritable();
        if (!requests.length) invalidRange("transaction documents");
        const ids = new Set<DocumentId>(), first = requests[0]!;
        const { kind = "replace", group, history = "record" } = first;
        const reset = history === "reset";
        validateHistoryGroup(group);
        if (!reset && history !== "record") invalidType("text history policy");
        if (reset && group !== undefined) throwError("A history reset cannot join an undo group.");
        const prepared = [];
        for (const request of requests) {
            if (request.source !== undefined && typeof request.source !== "string") invalidType("edit source");
            if (ids.has(request.documentId)) throwError("A document may appear only once in a transaction."); ids.add(request.documentId);
            if (request.origin !== first.origin || (request.kind ?? "replace") !== kind || request.group !== group
                || (request.history ?? "record") !== history) throwError("A text transaction has one origin and history policy.");
            const record = this.#records.get(request.documentId);
            if (!record) return refused("missing-document");
            const refusal = this.#validateEdit(record, request.expectedRevision, request.origin, input); if (refusal) return refusal;
            const view = request.view === undefined ? undefined : record.views.get(request.view.id);
            if ((request.view && view?.handle !== request.view) || ((request.selection || request.selectionSet) && !view)) throwError("Selection target must be a live view of this document.");
            if (request.selection && request.selectionSet) throwError("Choose a single selection or a selection set.");
            if ("text" in request && "edits" in request) invalidType("edit request");
            const before = record.buffer!;
            const result: StagedText = action ? this.#scope.read(() => stageTextTransaction(before, action))
                : "text" in request ? replaceDocumentBuffer(before, request.text) : before.apply(compactDocumentEdit(before, request.edits));
            const afterSelections = request.selectionSet ? createSelectionSet(result.buffer.length, request.selectionSet.ranges, request.selectionSet.primary)
                : request.selection ? createSelectionSet(result.buffer.length, [request.selection]) : undefined;
            const text = result.buffer !== before ? this.#prepareText(record, result.buffer, result.mapping, {
                parts: result.parts,
                wholeText: "text" in request, selectionFor: target => target === view ? afterSelections : undefined }) : undefined;
            const selection = !text && view && afterSelections
                ? this.#prepareView(view, request.documentId, record.state.get().revision, before, afterSelections, view.folds.get().index) : undefined;
            prepared.push({ request, record, units: result.changedUnits, view, text, selection });
        }
        const actual = prepared.filter(change => change.text);
        if (reset) {
            // Equal text also invalidates commands from before the host's restore.
            for (const id of ids) this.#history.forget(id);
        } else if (actual.length) {
            const changes = actual.map(change => historyChange(change.text!, change.units, change.view?.handle.id));
            this.#history.record(changes, first.origin, kind, requests.length === 1 ? group : undefined);
        }
        const changed = new Set<Store<unknown>>(), transactionId = actual.length ? ++this.#nextTransaction : 0;
        for (const change of prepared) {
            if (change.text) this.#commitText(change.text, first.origin, kind, transactionId, changed, change.request.source);
            if (change.selection) {
                const { view, state, folds } = change.selection;
                if (state !== view.state.get() || folds !== view.folds.get()) this.#history.seal(change.request.documentId);
                this.#commitView(change.selection, changed);
            }
        }
        const revisions = Object.freeze(prepared.map(change => Object.freeze({ documentId: change.request.documentId, revision: change.record.state.get().revision })));
        this.#syncHistory(changed); if (changed.size) { if (actual.length) this.#publish(changed); else this.#scope.deliver([...changed]); }
        return done(revisions);
    }
    /** Undo a history group at the supplied document revision. */
    undo(request: HistoryRequest): BatchEditResult { return this.#moveHistory(request, "undo"); }
    /** Reapply an undone history group at the supplied document revision. */
    redo(request: HistoryRequest): BatchEditResult { return this.#moveHistory(request, "redo"); }
    #moveHistory(request: HistoryRequest, direction: "undo" | "redo"): BatchEditResult {
        this.#scope.assertWritable();
        if (request.source !== undefined && typeof request.source !== "string") invalidType("edit source");
        const record = this.#records.get(request.documentId), origin = request.origin ?? "human";
        if (!record) return refused("missing-document");
        const refusal = this.#validateEdit(record, request.expectedRevision, origin); if (refusal) return refusal;
        const entry = this.#history.peek(request.documentId, direction);
        if (!entry) return refused("history-empty");
        if (!this.#history.available(entry, direction)) return refused("history-blocked");
        for (const change of entry.changes) {
            const participant = this.#records.get(change.documentId as DocumentId);
            if (!participant || participant.buffer !== (direction === "undo" ? change.after : change.before)) return refused("history-blocked");
            const denied = this.#validateEdit(participant, participant.state.get().revision, origin); if (denied) return denied;
        }
        const prepared = entry.changes.map(change => {
            const participant = this.#records.get(change.documentId as DocumentId)!, forward = change.mapping;
            const selections = new Map(change.selections.map(view => [view.viewId, view]));
            const undo = direction === "undo";
            return this.#prepareText(participant, undo ? change.before : change.after, undo ? forward.invert() : forward, {
                selectionFor(view) {
                    const saved = selections.get(view.handle.id);
                    if (saved && (view.handle.id === change.initiatingView
                        || sameSelectionSet(view.state.get().selectionSet, undo ? saved.after : saved.before))) {
                        return undo ? saved.before : saved.after;
                    }
                    // A sibling pane that moved after the edit keeps its live selections, mapped through the change.
                    return undefined;
                },
                undo: undo ? forward : undefined, parts: change.parts, wholeText: change.wholeText
            });
        });
        this.#history.move(entry, direction);
        const changed = new Set<Store<unknown>>(), transactionId = ++this.#nextTransaction, revisions = [];
        for (const text of prepared) {
            this.#commitText(text, origin, direction, transactionId, changed, request.source);
            revisions.push(Object.freeze({ documentId: text.record.handle.documentId, revision: text.state.revision }));
        }
        this.#syncHistory(changed); this.#publish(changed); return done(Object.freeze(revisions));
    }
    /** Prepare every projection before history, resource or view mutation, including linked documents. */
    #prepareText(record: ResourceRecord, buffer: TextBuffer, mapping: PositionMapping,
        options: { selectionFor?: (view: ViewRecord) => SelectionSet | undefined; wholeText?: boolean | undefined;
            undo?: PositionMapping | undefined; parts?: HistoryChange["parts"]; adopted?: ResourceMetadata } = {}): PreparedText {
        const current = record.state.get(), revision = current.revision + 1, before = record.buffer!;
        const state = readySnapshot(options.adopted ?? { ...current.metadata, dirty: !record.saved || !buffer.equals(record.saved.buffer) }, revision, buffer), views = [];
        const project = projectFolds(before, buffer, mapping, record.views.size > 1, options.undo, options.parts);
        const viewMapping = documentViewMapping(mapping, options.wholeText ? buffer : undefined, options.parts, !!options.undo);
        for (const view of record.views.values()) {
            const previous = view.state.get().selectionSet;
            const selections = options.selectionFor?.(view) ?? viewMapping.mapSelections(previous);
            const prior = view.folds.get().index;
            views.push(this.#prepareView(view, record.handle.documentId, revision, buffer, selections, project(view, prior)));
        }
        return { record, buffer, mapping, parts: options.parts, wholeText: options.wholeText, state, views, viewMapping };
    }
    #prepareView(view: ViewRecord, documentId: DocumentId, revision: number, buffer: TextBuffer,
        selections: SelectionSet, mapped: FoldIndex): PreparedView {
        const priorFolds = view.folds.get(), priorState = view.state.get();
        const index = revealIndexSelection(buffer, mapped, selections);
        return { view, folds: revision === priorFolds.revision && index === priorFolds.index ? priorFolds
            : snapshotFromIndex(revision, priorFolds.generation + 1, index),
            state: revision === priorState.revision && sameSelectionSet(priorState.selectionSet, selections) ? priorState : viewSnapshot(documentId, revision, selections) };
    }
    #commitView(prepared: PreparedView, changed: Set<Store<unknown>>): void {
        prepared.view.folds.set(prepared.folds, changed); prepared.view.state.set(prepared.state, changed);
    }
    #commitText(prepared: PreparedText, origin: EditOrigin, kind: DocumentChange["kind"], transactionId: number, changed: Set<Store<unknown>>, source?: string): void {
        const { record, buffer, mapping, state, views, viewMapping } = prepared;
        record.change = documentChange({ previousRevision: record.state.get().revision, revision: state.revision, mapping,
            transactionId, origin, kind, ...viewMapping, ...(source === undefined ? {} : { source }) }, record.buffer!, buffer);
        record.buffer = buffer; this.#setRecord(record, state, changed);
        for (const view of views) this.#commitView(view, changed);
    }
    #syncHistory(changed: Set<Store<unknown>>): void {
        for (const id of this.#history.takeChangedDocuments()) {
            const record = this.#records.get(id as DocumentId); if (!record) continue;
            const previous = record.history.get(), next = this.#history.snapshot(id);
            if (previous.undoDepth !== next.undoDepth || previous.redoDepth !== next.redoDepth) record.history.set(next, changed);
        }
    }
    #validateEdit(record: ResourceRecord, revision: number, origin: EditOrigin, input?: PendingInput): EditRefusal | undefined {
        const state = record.state.get();
        if (state.state !== "ready") return refused("not-ready");
        if (record.input && record.input !== input) return refused("input-pending");
        if (!state.metadata.capabilities.edit.includes(origin)) return readOnlyRefusal;
        if (state.revision !== revision) return stale;
        return undefined;
    }
    /** Update the document’s URI and language identity for providers. */
    setDocumentLanguage(documentId: DocumentId, language: DocumentLanguage | null): void {
        this.#scope.assertWritable();
        const record = this.#requireDocument(documentId);
        const current = record.language, next = documentLanguage(language);
        if (next?.uri === current?.uri && next?.languageId === current?.languageId) return;
        record.language = next;
        const changed = new Set<Store<unknown>>();
        this.#projectDocument(record, changed); this.#publish(changed);
    }
    /** Change which origins may edit the resource and whether it may be saved. */
    setCapabilities(documentId: DocumentId, permissions: Capabilities): void {
        this.#scope.assertWritable();
        const record = this.#requireDocument(documentId), state = record.state.get();
        const next = capabilities(permissions), current = state.metadata.capabilities;
        if (next.save === current.save && next.edit.length === current.edit.length
            && next.edit.every(origin => current.edit.includes(origin))) return;
        this.#updateMetadata(record, { capabilities: next });
    }

    /** Retain ownership; preventReload also protects captured work from replacement by a load. */
    acquire(documentId: DocumentId, options: Readonly<{ preventReload?: boolean }> = {}): ResourceLease {
        this.#scope.assertWritable();
        const record = this.#requireDocument(documentId), lease = Symbol("resource-lease");
        const preventReload = options.preventReload ?? false;
        record.leases.add(lease); if (preventReload) record.reloadReservations++;
        const release = () => {
            if (this.#scope.deferCleanup(release) || !record.leases.delete(lease)) return;
            if (preventReload) record.reloadReservations--;
            this.#scheduleRelease(record);
        };
        return Object.freeze({ documentId, active: () => record.leases.has(lease), dispose: release });
    }
    /** @internal Current view, lease and save counts. */
    ownership(documentId: DocumentId): Readonly<{ leases: number; saves: number }> {
        const record = this.#requireDocument(documentId);
        return Object.freeze({ leases: record.leases.size + record.views.size, saves: record.saveReservations });
    }
    /** Capture a load request whose reply expires on replacement or release. */
    beginLoad(documentId: DocumentId): ResourceLoad {
        this.#scope.assertWritable();
        const record = this.#requireDocument(documentId);
        if (record.metadata.get().dirty || record.metadata.get().inputPending || record.saveReservations || record.reloadReservations)
            throwError("Cannot refresh local or pending work.");
        const lease = this.acquire(documentId);
        record.loading?.dispose();
        record.loading = lease;
        const state = record.state.get();
        // Superseding refreshes share the last settled value, even while the resource shows loading.
        record.beforeLoad ??= state;
        const dispose = () => {
            if (record.loading !== lease || this.#scope.deferCleanup(dispose)) return;
            const before = record.beforeLoad!;
            delete record.beforeLoad;
            delete record.loading;
            lease.dispose();
            const current = record.state.get();
            if (current.state !== "loading") return;
            const restored = before.state === "loading" ? { state: "failed" as const, revision: before.revision } : before;
            const failure = before.state === "loading" ? "Load ended without content." : before.metadata.failure;
            this.#commitRecord(record, { ...restored, metadata: { ...current.metadata, state: restored.state, failure } });
        };
        this.#commitRecord(record, { state: "loading", revision: state.revision, metadata: { ...state.metadata, state: "loading", failure: null } });
        return Object.freeze({ dispose, accept: (loaded: LoadedResource) => {
            try {
                this.#scope.assertWritable();
                if (record.loading !== lease) return false;
                const value = loaded.text;
                const serverVersion = loaded.serverVersion ?? null;
                if (record.loading !== lease) return false;
                if (typeof value !== "string") invalidType("loaded text");
                const current = record.state.get();
                record.buffer = TextBuffer.from(value);
                record.saved = savedBaseline(record.buffer, serverVersion);
                record.change = null;
                this.#history.forget(documentId);
                const changed = new Set<Store<unknown>>(), revision = current.revision + 1;
                this.#setRecord(record, readySnapshot({ ...current.metadata, state: "ready", dirty: false,
                    serverVersion, failure: null, saveStatus: "idle" }, revision, record.buffer), changed);
                for (const view of record.views.values()) {
                    view.folds.set(foldingSnapshot(record.buffer!, revision, view.folds.get().generation + 1), changed);
                    view.state.set(viewSnapshot(documentId, revision, createSelectionSet(record.buffer!.length, [{ anchor: 0, head: 0 }])), changed);
                }
                this.#syncHistory(changed); this.#publish(changed);
                return true;
            } finally { dispose(); }
        }, fail: (message: string) => {
            try {
                this.#scope.assertWritable();
                if (record.loading !== lease) return false;
                const current = record.state.get();
                this.#commitRecord(record, { state: "failed", revision: current.revision,
                    metadata: { ...current.metadata, state: "failed", failure: message } });
                return true;
            } finally { dispose(); }
        } });
    }

    /** Install an authoritative text version and its saved baseline in one publication. */
    adoptSaved(documentId: DocumentId, version: Readonly<{ text: string | TextBuffer; serverVersion: string | null; history: "record" | "reset"; expectedRevision: number | "latest"; source?: string }>): EditResult {
        return singleRevision(this.adoptSavedDocuments([{ ...version, documentId }], version));
    }
    /** Install related saved versions together. Undo restores the previous working text across the batch. */
    adoptSavedDocuments(versions: readonly Readonly<{ documentId: DocumentId; text: string | TextBuffer; serverVersion: string | null; expectedRevision: number | "latest" }>[],
        options: Readonly<{ history: "record" | "reset"; source?: string }>): BatchEditResult {
        this.#scope.assertWritable();
        if (!versions.length) invalidRange("saved documents");
        if ((options.source !== undefined && typeof options.source !== "string") || (options.history !== "record" && options.history !== "reset"))
            invalidType("saved text options");
        const documents = new Set<DocumentId>(), history: HistoryChange[] = [];
        const prepared: (PreparedText | Pick<PreparedText, "record" | "buffer" | "state">)[] = [];
        for (const version of versions) {
            const { documentId } = version;
            const record = this.#records.get(documentId);
            if (!record) return refused("missing-document");
            if (documents.has(documentId)) throwError("A saved document may appear only once.");
            documents.add(documentId);
            const state = record.state.get();
            if (!record.buffer || state.state !== "ready" || record.saveReservations || record.reloadReservations) return refused("not-ready");
            if (state.metadata.inputPending) return refused("input-pending");
            if (writeRevision(version.expectedRevision, state.revision) !== state.revision) return stale;
            if (state.metadata.dirty && !state.metadata.capabilities.edit.includes("host")) return readOnlyRefusal;
            if (version.serverVersion !== null && typeof version.serverVersion !== "string") invalidType("saved text version");
            const before = record.buffer, { buffer, mapping, changedUnits: units } = replaceDocumentBuffer(before, version.text);
            const metadata: ResourceMetadata = { ...state.metadata, serverVersion: version.serverVersion, dirty: false, saveStatus: "idle", failure: null };
            if (!units) {
                prepared.push({ record, buffer: before, state: sameMetadata(state.metadata, metadata) ? state : withMetadata(state, metadata) });
                continue;
            }
            const text = this.#prepareText(record, buffer, mapping, { wholeText: true, adopted: metadata });
            prepared.push(text);
            if (options.history === "record") history.push(historyChange(text, units));
        }
        for (const id of documents) { if (options.history === "reset") this.#history.forget(id); else this.#history.seal(id); }
        if (history.length) this.#history.record(history, "host", "canonical");
        const changed = new Set<Store<unknown>>(); let transaction: number | undefined;
        const revisions = prepared.map(text => {
            text.record.saved = savedBaseline(text.buffer, text.state.metadata.serverVersion);
            if ("mapping" in text) this.#commitText(text, "host", "canonical", transaction ??= ++this.#nextTransaction, changed, options.source);
            else if (text.record.state.get() !== text.state) this.#setRecord(text.record, text.state, changed);
            return Object.freeze({ documentId: text.record.handle.documentId, revision: text.state.revision });
        });
        this.#syncHistory(changed); if (changed.size) this.#publish(changed);
        return done(Object.freeze(revisions));
    }

    #saveRefusal(documentId: DocumentId): SaveRefusal | undefined {
        const metadata = this.#records.get(documentId)?.metadata.get();
        if (metadata?.state !== "ready") return "not-ready";
        if (!metadata.capabilities.save) return "save-denied";
        if (metadata.inputPending) return "input-pending";
        return undefined;
    }
    /** Reserve a write of the current text after earlier saves for this document. */
    captureSave(documentId: DocumentId, review?: SaveReview): SaveCapture<SaveTicket> {
        this.#scope.assertWritable();
        const reason = this.#saveRefusal(documentId);
        if (reason) return refused(reason);
        const record = this.#records.get(documentId)!;
        if (review) {
            if (!isNonNegativeInteger(review.revision) || (review.serverVersion !== null && typeof review.serverVersion !== "string"))
                invalidType("reviewed save version");
            if (review.revision !== record.state.get().revision || record.saveReservations) return stale;
        }
        return done(this.#reserveSave(record, () => requireSavePermission(record.metadata.get()), review?.serverVersion));
    }
    /** Reserve all requested documents together for a batch write. */
    captureSaves(ids: readonly DocumentId[]): SaveCapture<readonly SaveTicket[]> {
        this.#scope.assertWritable();
        const group = [...ids];
        if (new Set(group).size !== group.length) throwError("Capture each document once per save.");
        for (const id of group) {
            const reason = this.#saveRefusal(id);
            if (reason) return refused(reason);
        }
        const check = (documentId: DocumentId) => requireSavePermission(this.#records.get(documentId)!.metadata.get());
        return done(Object.freeze(group.map(id => this.#reserveSave(this.#records.get(id)!, check))));
    }
    #reserveSave(record: ResourceRecord, group: GroupTicket[typeof saveGroup], reviewedVersion?: string | null): GroupTicket {
        const documentId = record.handle.documentId, initial = record.state.get();
        const capturedBuffer = record.buffer!, value = record.document.get()!.text(), revision = initial.revision;
        const lease = this.acquire(documentId), id = `save-${++this.#nextId}`;
        this.#history.seal(documentId);
        const previous = record.saveTail;
        let release!: () => void;
        const turn = record.saveTail = new Promise<void>(resolve => { release = resolve; });
        record.saveReservations++;
        let used = false;
        const status = (saveStatus: ResourceMetadata["saveStatus"]) => {
            if (record.metadata.get().saveStatus !== saveStatus) this.#updateMetadata(record, { saveStatus });
        };
        const accept = (submission: SaveSubmission, response: Extract<SaveResponse, { kind: "saved" }>): SaveReceipt => {
            const savedValue = response.canonical === undefined ? value : response.canonical;
            if (typeof savedValue !== "string") invalidType("canonical text");
            // The save reservation keeps this document ready until settlement.
            const current = record.document.get()!, metadata = record.metadata.get();
            const savedBuffer = savedValue === value ? capturedBuffer : TextBuffer.from(savedValue);
            const canonicalApplied = current.revision === revision && metadata.capabilities.edit.includes("host")
                && !metadata.inputPending
                && response.applyCanonical !== false
                && !record.buffer!.equals(savedBuffer);
            const canonical = canonicalApplied ? record.buffer!.apply([textDifference(current.text(), savedValue)!]) : undefined;
            const text = canonical ? this.#prepareText(record, canonical.buffer, canonical.mapping, { wholeText: true }) : undefined;
            if (canonical && text) this.#history.record([historyChange(text, canonical.changedUnits)], "host", "canonical");
            record.saved = savedBaseline(savedBuffer, response.serverVersion);
            const receipt = Object.freeze({ submission, savedValue, serverVersion: response.serverVersion, canonicalApplied });
            const changed = new Set<Store<unknown>>();
            const saved = { serverVersion: response.serverVersion, saveStatus: record.saveReservations > 1 ? "saving" : "idle" } as const;
            if (text) this.#commitText(text, "host", "canonical", ++this.#nextTransaction, changed);
            const next = record.state.get();
            this.#setRecord(record, withMetadata(next, { ...next.metadata, ...saved, dirty: !record.buffer!.equals(savedBuffer) }), changed);
            this.#history.seal(record.handle.documentId);
            this.#syncHistory(changed);
            this.#publish(changed); return receipt;
        };
        async function execute(operation: SaveWriter): Promise<SaveResult>;
        async function execute(operation: SaveSettlement): Promise<SaveResult | SaveFailure | Abandoned>;
        async function execute(operation: SaveWriter | SaveSettlement): Promise<SaveResult | SaveFailure | Abandoned> {
            writable();
            if (used) throwError("This save ticket was already used. Capture a new save.");
            used = true;
            try {
                if (previous) await previous;
                if (typeof operation !== "function") {
                    if (operation?.kind === "abandoned") return operation;
                    if (operation?.kind === "failed") {
                        status("failed");
                        return operation;
                    }
                }
                const current = record.metadata.get();
                const submission = Object.freeze({ id, documentId, key: initial.metadata.key, revision, text: value,
                    expectedServerVersion: reviewedVersion === undefined ? current.serverVersion : reviewedVersion });
                let response: SaveResponse;
                if (typeof operation === "function") {
                    requireSavePermission(current);
                    status("saving");
                    response = await operation(submission);
                } else response = operation;
                const serverVersion = response?.serverVersion;
                if (typeof serverVersion !== "string" || !(response.kind === "saved" || response.kind === "conflict"
                    || response.kind === "unknown" && typeof response.storedValue === "string")) {
                    return invalidType("save response");
                }
                if (response.kind === "unknown") {
                    if (response.storedValue === value) response = { kind: "saved", serverVersion };
                    else if (serverVersion === submission.expectedServerVersion) throwError("Save could not be confirmed.");
                }
                if (response.kind === "saved") return Object.freeze({ kind: "saved", receipt: accept(submission, response) });
                status("conflict");
                return Object.freeze({ kind: "conflict", serverVersion });
            } catch (error) {
                status("failed");
                throw error;
            } finally {
                record.saveReservations--;
                if (record.saveTail === turn) delete record.saveTail;
                lease.dispose();
                if (!record.saveReservations && record.metadata.get().saveStatus === "saving") status("idle");
                release();
            }
        }
        const writable = () => this.#scope.assertWritable();
        return Object.freeze({ documentId, revision, text: value, run: execute, settle: execute, [saveGroup]: group });
    }

    /** Release now, or after the last view or lease is released. Unsaved changes cancel a non-discarding release. */
    release(documentId: DocumentId, { discard = false, releaseLanguageUri = false }:
        Readonly<{ discard?: boolean; releaseLanguageUri?: boolean }> = {}): void {
        const record = this.#requireDocument(documentId);
        if (this.#scope.deferCleanup(() => {
            if (this.#records.has(documentId)) this.release(documentId, { discard, releaseLanguageUri });
        })) return;
        if (record.metadata.get().dirty && !discard) throwError("Explicit discard is required to release unsaved work.");
        if (!record.views.size && !record.leases.size) { this.#release(record); return; }
        record.discardOnRelease = discard;
        if (releaseLanguageUri) this.setDocumentLanguage(documentId, null);
    }
    #scheduleRelease(record: ResourceRecord): void {
        if (record.discardOnRelease === undefined || record.releaseQueued) return;
        record.releaseQueued = true;
        // A host can acquire another lease before the command finishes.
        this.#scope.afterCommand(() => {
            record.releaseQueued = false;
            if (record.discardOnRelease === undefined) return;
            if (record.metadata.get().dirty && !record.discardOnRelease) delete record.discardOnRelease;
            else if (!record.views.size && !record.leases.size) this.#release(record);
        });
    }
    #release(record: ResourceRecord): void {
        const id = record.handle.documentId, state = record.state.get();
        record.buffer = null; record.saved = null; record.change = null;
        this.#history.forget(record.handle.documentId);
        this.#records.delete(id); this.#resourceKeys.delete(resourceKeyIdentity(state.metadata.key)); delete record.discardOnRelease;
        const changed = new Set<Store<unknown>>();
        this.#setRecord(record, { state: "released", revision: state.revision,
            metadata: { ...state.metadata, state: "released", dirty: false, failure: null } }, changed);
        record.history.set(Object.freeze({ undoDepth: 0, redoDepth: 0 }), changed); this.#syncHistory(changed);
        this.#publish(changed);
        for (const store of [record.state, record.metadata, record.history, record.document]) store.close("Resource", true);
    }
    #projectDocument(record: ResourceRecord, changed: Set<Store<unknown>>): void {
        const state = record.state.get(), previous = record.document.get();
        if (state.state !== "ready") { record.document.set(undefined, changed); return; }
        const language = record.language;
        if (previous?.revision === state.revision && previous.language === language) return;
        const buffer = record.buffer!;
        record.document.set(Object.freeze({ documentId: record.handle.documentId, key: state.metadata.key,
            title: state.metadata.title, buffer, text: state.text, revision: state.revision, language,
            change: record.change }), changed);
    }
    #setRecord(record: ResourceRecord, next: ResourceSnapshot, changed: Set<Store<unknown>>): void {
        const previous = record.metadata.get();
        const metadata = sameMetadata(previous, next.metadata) ? previous : Object.freeze(next.metadata);
        record.metadata.set(metadata, changed);
        record.state.set(withMetadata(next, metadata), changed);
        this.#projectDocument(record, changed);
    }
    #updateMetadata(record: ResourceRecord, patch: Partial<ResourceMetadata>): void {
        const state = record.state.get();
        this.#commitRecord(record, withMetadata(state, { ...state.metadata, ...patch }));
    }
    #commitRecord(record: ResourceRecord, next: ResourceSnapshot): void {
        const changed = new Set<Store<unknown>>(); this.#setRecord(record, next, changed); this.#publish(changed);
    }
    #publish(changed: Set<Store<unknown>>): void {
        // Scoped consumers need no coarse inventory. A requested snapshot is captured in full,
        // so held older snapshots stay immutable even after later publications or resource release.
        this.#snapshot = undefined;
        this.#state.set(this.#state.get() + 1, changed);
        this.#scope.deliver([...changed]);
    }
}
