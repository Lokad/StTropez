import { throwDisposed } from "../core/bounds.ts";
import { rpcCodes, cancelledRequest, throwStaleRequest, closedConnection, RpcError } from "./wire.ts";
import { disconnected, refused } from "../core/outcome.ts";
import { NotificationScope, Store, type Observable } from "../core/observable.ts";
import type { DocumentId, DocumentSnapshot } from "../core/workspace.ts";
import type { JsonValue } from "./wire.ts";
import type {
    LspCall,
    LspConnectContext,
    LspDocument,
    LspDocumentCapture,
    LspDocumentFeature,
    LspFeature,
    LspDocumentSnapshot
} from "./lsp-session.ts";
import { rawRequest } from "./lsp-scope-requests.ts";
import {
    featureScope,
    beginReadRequest,
    bindProject,
    sameDocument,
    type LspPrepare,
    type LspScopeAccess,
    type LspReadRequest,
    type LspWorkspace,
    type LspWorkspaceSnapshot
} from "./lsp-workspace.ts";
import { createLspTargets } from "./lsp-targets.ts";
import type { LspTargetContext } from "./lsp-targets.ts";

export interface LspDocumentRequest {
    readonly document: DocumentSnapshot;
    readonly prepare?: LspPrepare | undefined;
}
export type LspPositionRequest = LspDocumentRequest & Readonly<{ offset: number }>;
export type LspProjectRequest = LspDocumentRequest & Readonly<{ project?: readonly DocumentSnapshot[] }>;

type FeatureOptions = readonly Readonly<Record<string, JsonValue>>[];
type FeatureControls<Method extends LspDocumentFeature> = Omit<LspFeatureClient<Method, never, never>, "run">;
export interface LspFeatureClient<
    Method extends LspDocumentFeature,
    Request,
    Result
> extends Observable<LspWorkspaceSnapshot> {
    /** Report whether a request for this feature is pending. */
    readonly isBusy: () => boolean;
    /** Cancel this client’s pending requests. */
    readonly cancel: () => void;
    /** Release the client and its retained requests. */
    readonly dispose: () => void;
    /** Read the negotiated options for this document and method. */
    readonly options: (document: DocumentSnapshot, method?: Method) => readonly Readonly<Record<string, JsonValue>>[];
    /** Send the feature request and return a cancellable call. */
    readonly run: (request: Request) => LspCall<Result>;
}

type Request = {
    wire: LspReadRequest;
    pending: number;
    stopDeadline?: () => void;
    reject: (error: unknown) => void;
    cancellation: Promise<never>;
    cleanups: Set<() => void>;
    identities: ReadonlyMap<LspDocument, LspDocumentSnapshot>;
};

type Project = ReadonlyMap<string, LspDocument>;
type ResolveMethod = "completionItem/resolve" | "codeAction/resolve" | "documentLink/resolve";
export type PrepareLanguageRequest = (
    method: LspFeature | "completionItem/resolve" | "codeAction/resolve" | "documentLink/resolve",
    scope: LspScopeAccess
) => Promise<unknown> | undefined;
export type LspDocumentOwner = ReturnType<typeof retainLspDocument> & {
    prepare?: PrepareLanguageRequest | undefined;
};

/** Features in a mounted view borrow the same binding. Overlapping projects retain other bindings independently. */
export function retainLspDocument(provider: LspWorkspace, documentId: DocumentId) {
    const scope = provider[featureScope]();
    let binding: LspDocument;
    try {
        binding = scope.attachDocument(documentId);
    } catch (error) {
        scope.dispose();
        throw error;
    }
    const references = new Map([[binding, 1]]);
    function release(project: Project) {
        for (const document of project.values()) {
            const count = references.get(document)! - 1;
            if (count) references.set(document, count);
            else {
                references.delete(document);
                document.dispose();
            }
        }
    }
    function replace(previous: Project, snapshots: readonly DocumentSnapshot[]) {
        const project = scope[bindProject](snapshots);
        for (const document of project.values()) references.set(document, (references.get(document) ?? 0) + 1);
        release(previous);
        return project;
    }
    function refusal(method: LspDocumentFeature) {
        if (scope.getSnapshot().phase !== "ready") return disconnected;
        return scope.canRequest(method, binding) ? undefined : refused("unsupported");
    }
    return { provider, scope, binding, replace, release, refusal, dispose: scope.dispose };
}

/** One latest intent per feature. The editor can own the scope and bindings for several features. */
export function createLspClient<Method extends LspDocumentFeature>(
    owner: LspWorkspace | LspDocumentOwner,
    ...methods: [Method, ...Method[]]
) {
    const shared = "createScope" in owner ? undefined : owner;
    const provider = "createScope" in owner ? owner : owner.provider;
    const scope = shared?.scope ?? provider[featureScope]();
    const notifications = new NotificationScope(() => {});
    const updates = new Store(0, notifications);
    let disposed = false,
        latest: Request | undefined,
        notificationQueued = false;
    let documents: ReadonlyMap<string, LspDocument> = new Map();
    function setDocuments(snapshots: readonly DocumentSnapshot[]) {
        documents = shared ? shared.replace(documents, snapshots) : scope.setDocuments(snapshots);
        return documents;
    }
    const notify = () => {
        notificationQueued = false;
        notifications.publish(updates, updates.get() + 1);
    };
    // Publish only after the call and its rejection handlers exist. A listener may cancel
    // or replace the intent; an already-delivered state change absorbs the queued update.
    const queueNotify = () => {
        if (disposed || notificationQueued) return;
        notificationQueued = true;
        void Promise.resolve().then(() => {
            if (!disposed && notificationQueued) notify();
        });
    };
    let stop: () => void;
    try {
        stop = scope.subscribe(notify);
    } catch (error) {
        if (!shared) scope.dispose();
        throw error;
    }
    const release = () => {
        if (shared) shared.release(documents);
        else for (const document of documents.values()) document.dispose();
        documents = new Map();
    };
    const invalidate = (releaseDocuments: boolean, reason: unknown = cancelledRequest()) => {
        const previous = latest;
        latest = undefined;
        if (previous) {
            previous.stopDeadline?.();
            delete previous.stopDeadline;
            previous.reject(reason);
            previous.wire.dispose();
            for (const cleanup of [...previous.cleanups]) cleanup();
            previous.cleanups.clear();
        }
        if (releaseDocuments) release();
    };
    const current = (request: Request) => latest === request;
    const guard = (request: Request) => {
        if (!current(request)) throw cancelledRequest();
    };
    const validate = (request: Request) => {
        guard(request);
        // Validation must not rebind a captured project or miss unflushed Workspace edits.
        for (const [document, snapshot] of request.identities)
            if (!scope.isDocumentCurrent(document, snapshot)) throwStaleRequest();
    };
    const wait = async <T>(request: Request, work: () => Promise<T>, interrupted?: () => boolean) => {
        guard(request);
        request.pending++;
        queueNotify();
        try {
            const result = async () => {
                if (request.pending === 1) {
                    request.stopDeadline = provider.scheduleFeatureDeadline(() => {
                        if (current(request))
                            invalidate(true, new RpcError(rpcCodes.timeout, "Language request timed out."));
                    });
                }
                return work();
            };
            return await Promise.race([result(), request.cancellation]);
        } catch (error) {
            if (current(request) && !interrupted?.()) invalidate(true, error);
            throw error;
        } finally {
            if (--request.pending === 0) {
                request.stopDeadline?.();
                delete request.stopDeadline;
            }
            if (current(request) || !latest) notify();
        }
    };
    type Params = (capture: LspDocumentCapture) => Record<string, JsonValue>;
    async function receive(
        op: Request,
        { document, project, prepare }: LspProjectRequest,
        method: LspDocumentFeature,
        params: Params,
        wireMethod?: ResolveMethod
    ) {
        if (
            project &&
            !sameDocument(
                project.find((snapshot) => snapshot.documentId === document.documentId),
                document
            )
        )
            throwStaleRequest();
        setDocuments(project ?? [document]);
        op.identities = new Map([...documents.values()].map((document) => [document, document.getSnapshot()]));
        const target = documents.get(document.documentId);
        if (!target) throw new Error("LSP source is outside the captured project.");
        const connection = scope.getSnapshot();
        if (shared ? connection.phase !== "ready" : connection.phase === "disconnected" && connection.epoch !== 0)
            throw closedConnection("LSP connection requires an explicit host connect or reconnect.");
        await scope.ensureConnected();
        validate(op);
        await op.wire.flush();
        validate(op);
        if (shared?.prepare) {
            await shared.prepare(wireMethod ?? method, op.wire);
            validate(op);
        }
        if (prepare) await prepare(op.wire);
        validate(op);
        let capture: LspDocumentCapture | undefined, captures: ReadonlyMap<string, LspDocumentCapture> | undefined;
        const captureParams = (value: LspDocumentCapture) => {
            validate(op);
            captures = scope.captureProject(method, op.identities.keys());
            capture = value;
            return params(value);
        };
        const call = wireMethod
            ? (() => {
                  if (!scope.canRequest(method, target))
                      throw new RpcError(rpcCodes.methodNotFound, "LSP feature unavailable.");
                  const value = scope.synchronized(target, method);
                  if (!value) throwStaleRequest();
                  const body = captureParams(value);
                  validate(op);
                  return op.wire[rawRequest](wireMethod, body);
              })()
            : op.wire.requestDocument(method, target, (_index, _document, value) => captureParams(value));
        const response = await call.result;
        validate(op);
        const isGenerationCurrent = () =>
            current(op) &&
            scope.getSnapshot().phase === "ready" &&
            scope.getSnapshot().epoch === capture!.epoch &&
            scope.getSnapshot().registrationVersion(method) === capture!.registrationGeneration;
        const targets = createLspTargets(captures!, scope.resolveTarget, {
            source: capture!.document,
            isCurrent: isGenerationCurrent,
            reportError: scope.reportError,
            onCancel: (listener) => {
                op.cleanups.add(listener);
                return () => {
                    op.cleanups.delete(listener);
                };
            }
        });
        const isCurrent = targets.isCurrent;
        if (!isCurrent()) throwStaleRequest();
        return Object.freeze({
            response,
            capture: capture!,
            captures: captures!,
            target,
            isCurrent,
            isGenerationCurrent,
            targetForUri: targets.get,
            resolveTargets: (uris: readonly string[], purpose: LspTargetContext["purpose"]) =>
                wait(op, async () => {
                    const stop = scope.subscribe(() => {
                        if (!isCurrent())
                            void Promise.resolve().then(() => {
                                if (current(op) && !isCurrent()) {
                                    invalidate(true);
                                    notify();
                                }
                            });
                    });
                    try {
                        await targets.resolve(uris, purpose);
                        validate(op);
                        if (!isCurrent()) throwStaleRequest();
                    } finally {
                        stop();
                    }
                }),
            decode: <T>(read: () => T): T => {
                try {
                    validate(op);
                    if (!isCurrent()) throwStaleRequest();
                    return read();
                } catch (error) {
                    if (current(op)) {
                        invalidate(true, error);
                        notify();
                    }
                    throw error;
                }
            },
            follow: (
                feature: LspDocumentFeature,
                wireMethod: LspDocumentFeature | ResolveMethod,
                values: JsonValue,
                prepareFollow?: LspPrepare,
                onCancel?: LspConnectContext["onCancel"]
            ) => {
                let interrupted = false,
                    unsubscribe: (() => void) | undefined;
                const check = () => {
                    if (interrupted) throw cancelledRequest();
                    validate(op);
                    if (!isCurrent()) throwStaleRequest();
                };
                const send = async () => {
                    check();
                    if (shared?.prepare) {
                        await shared.prepare(wireMethod, followWire);
                        check();
                    }
                    if (prepareFollow) {
                        await prepareFollow(followWire);
                        check();
                    }
                    if (!scope.canRequest(feature, target))
                        throw new RpcError(rpcCodes.methodNotFound, "LSP feature unavailable.");
                    const body = { ...(values as Record<string, JsonValue>) };
                    delete body.textDocument;
                    const next =
                        feature === wireMethod
                            ? followWire.requestDocument(feature, target, () => {
                                  check();
                                  return body;
                              })
                            : followWire[rawRequest](wireMethod, values);
                    const result = await next.result;
                    check();
                    return result;
                };
                const followWire = scope[beginReadRequest](
                    () => invalidate(false),
                    () => {
                        check();
                        return op.identities.keys();
                    }
                );
                op.cleanups.add(followWire.dispose);
                return wait(
                    op,
                    () => {
                        if (!onCancel) return send();
                        return new Promise<JsonValue>((resolve, reject) => {
                            unsubscribe = onCancel(() => {
                                interrupted = true;
                                reject(cancelledRequest());
                                followWire.dispose();
                            });
                            if (!interrupted) void send().then(resolve, reject);
                        });
                    },
                    () => interrupted
                ).finally(() => {
                    unsubscribe?.();
                    followWire.dispose();
                    op.cleanups.delete(followWire.dispose);
                });
            }
        });
    }
    function request<T>(
        input: LspProjectRequest,
        method: LspDocumentFeature,
        params: Params,
        read: (response: Awaited<ReturnType<typeof receive>>) => T | Promise<T>,
        wireMethod?: ResolveMethod
    ): LspCall<T> {
        if (disposed) throwDisposed("LSP feature client");
        invalidate(false);
        let reject!: (error: unknown) => void;
        const cancellation = new Promise<never>((_resolve, no) => {
            reject = no;
        });
        let wire: LspReadRequest;
        try {
            wire = scope[beginReadRequest](
                () => invalidate(false),
                () => {
                    validate(op);
                    return op.identities.keys();
                }
            );
        } catch (error) {
            return Object.freeze({ result: Promise.reject(error), cancel: () => {} });
        }
        const op: Request = { wire, identities: new Map(), pending: 0, cancellation, reject, cleanups: new Set() };
        latest = op;
        let finished = false;
        const result = wait(op, async () => {
            try {
                const value = await receive(op, input, method, params, wireMethod);
                guard(op);
                return await read(value);
            } finally {
                finished = true;
            }
        });
        // Completed calls may be released by a view without invalidating their published result.
        return Object.freeze({
            result,
            cancel: () => {
                if (!finished && current(op)) invalidate(false);
            }
        });
    }
    return Object.freeze({
        methods,
        scope,
        request,
        notify,
        setDocuments,
        getSnapshot: scope.getSnapshot,
        subscribe: updates.observable.subscribe,
        options: (document: DocumentSnapshot, method: LspDocumentFeature) => {
            if (disposed) throwDisposed("LSP feature client");
            return provider.queryFeatureOptions(method, document);
        },
        isBusy: () => (latest?.pending ?? 0) > 0,
        cancel: () => {
            if (!disposed) {
                invalidate(false);
                notify();
            }
        },
        dispose: () => {
            if (disposed) return;
            updates.close("LSP feature client", () => {
                disposed = true;
                invalidate(true);
                stop();
                if (!shared) scope.dispose();
            });
        }
    });
}

/** Common public controls over the existing request owner; feature state stays with its client. */
export function lspFeatureHandle<Method extends LspDocumentFeature>(
    client: Omit<FeatureControls<Method>, "options"> &
        Readonly<{
            methods: readonly [Method, ...Method[]];
            options: (document: DocumentSnapshot, method: Method) => FeatureOptions;
        }>,
    controls: Partial<Pick<FeatureControls<Method>, "isBusy" | "cancel" | "dispose">> = {}
): FeatureControls<Method> {
    return Object.freeze({
        getSnapshot: client.getSnapshot,
        subscribe: client.subscribe,
        isBusy: controls.isBusy ?? client.isBusy,
        cancel: controls.cancel ?? client.cancel,
        dispose: controls.dispose ?? client.dispose,
        options: (document: DocumentSnapshot, method: Method = client.methods[0]) => {
            if (!client.methods.includes(method)) throw new TypeError("Method is outside this LSP feature client.");
            return client.options(document, method);
        }
    });
}

export function documentFeature<M extends LspDocumentFeature, I extends LspDocumentRequest, T>(
    provider: LspWorkspace | LspDocumentOwner,
    method: M,
    params: (input: I, capture: LspDocumentCapture) => Record<string, JsonValue>,
    decode: (response: JsonValue, capture: LspDocumentCapture, current: () => boolean) => T
): LspFeatureClient<M, I, T> {
    const client = createLspClient(provider, method);
    return Object.freeze({
        ...lspFeatureHandle(client),
        run: (input: I) =>
            client.request(
                input,
                method,
                (capture) => params(input, capture),
                (value) => value.decode(() => decode(value.response, value.capture, value.isCurrent))
            )
    });
}

export function positionParams(input: LspPositionRequest, capture: LspDocumentCapture) {
    return { position: capture.index.at(input.offset) };
}
