import { disconnected, done, failed, stale } from "../core/outcome.ts";
import type { LspCall, LspDocument, LspRequestContext, LspSession } from "./lsp-session.ts";
import type { LspReadRequest, LspScopeAccess, FeatureScope, LspWorkspaceSnapshot } from "./lsp-workspace.ts";
import { cancelledRequest, isStaleRequest, type JsonValue } from "./wire.ts";

/** Minimal abort-event contract shared by browser and headless hosts. */
export interface CancelSignal {
    readonly aborted: boolean;
    addEventListener(type: "abort", listener: () => void): void;
    removeEventListener(type: "abort", listener: () => void): void;
}

export const rawRequest = Symbol("scoped wire request");
export type WireRequest = (method: string, params?: JsonValue, timeoutMs?: number) => LspCall<JsonValue>;

export function customRequest(
    send: WireRequest,
    snapshot: () => LspWorkspaceSnapshot,
    generation: () => number | undefined
): LspScopeAccess["request"] {
    return async (method, params, { signal, timeoutMs } = {}) => {
        const captured = generation(),
            { epoch, phase } = snapshot();
        const expired = () => signal?.aborted || generation() !== captured || snapshot().epoch !== epoch;
        if (captured === undefined || signal?.aborted || phase === "disposed") return stale;
        if (phase !== "ready") return disconnected;
        let call: LspCall<JsonValue> | undefined;
        try {
            call = send(method, params, timeoutMs);
            signal?.addEventListener("abort", call.cancel);
            if (signal?.aborted) call.cancel();
            const value = await call.result;
            return expired() ? stale : done(value);
        } catch (error) {
            return expired() || snapshot().phase !== "ready" || isStaleRequest(error) ? stale : failed(error);
        } finally {
            if (call) signal?.removeEventListener("abort", call.cancel);
        }
    };
}

type Subscribe = (listener: () => void) => () => void;
type Report = (error: unknown) => void;
type Handler = Parameters<LspSession["onRequest"]>[1];

/** The host observes the wire request and the lifetime of its local owner through one context. */
export function requestContext(
    parent: Pick<LspRequestContext, "id" | "epoch">,
    isCurrent: () => boolean,
    listen: Subscribe,
    report: Report
): LspRequestContext {
    return Object.freeze({
        id: parent.id,
        epoch: parent.epoch,
        isCurrent,
        get cancelled() {
            return !isCurrent();
        },
        onCancel(listener) {
            let active = true;
            let stop = () => {};
            const check = () => {
                if (!active || isCurrent()) return;
                active = false;
                stop();
                void Promise.resolve().then(listener).catch(report);
            };
            stop = listen(check);
            if (!active) stop();
            else check();
            return () => {
                active = false;
                stop();
            };
        }
    } satisfies LspRequestContext);
}

export function scopeRequestHandler(
    handler: Handler,
    scope: { generation: number; interruptions: Set<() => void> },
    current: (generation: number) => boolean,
    report: Report
): Handler {
    return (value, parent) =>
        new Promise((resolve, reject) => {
            const generation = scope.generation;
            const isCurrent = () => current(generation) && parent.isCurrent();
            const listeners = new Set<() => void>();
            let done = false;
            let stopRemote = () => {};
            function finish(complete: () => void) {
                if (done) return;
                done = true;
                scope.interruptions.delete(invalidate);
                stopRemote();
                listeners.clear();
                complete();
            }
            function invalidate() {
                if (isCurrent()) return;
                for (const notify of listeners) notify();
                finish(() => reject(cancelledRequest()));
            }
            const captured = requestContext(
                parent,
                isCurrent,
                (notify) => {
                    if (isCurrent()) listeners.add(notify);
                    return () => listeners.delete(notify);
                },
                report
            );
            scope.interruptions.add(invalidate);
            stopRemote = parent.onCancel(invalidate);
            if (done) stopRemote();
            else invalidate();
            void Promise.resolve()
                .then(() => {
                    if (!isCurrent()) throw cancelledRequest();
                    return handler(value, captured);
                })
                .then(
                    (result) =>
                        finish(() => {
                            if (isCurrent()) resolve(result);
                            else reject(cancelledRequest());
                        }),
                    (error) => finish(() => reject(error))
                );
        });
}

/** A feature or follow-up cancels only its own wire calls. Closing the scope interrupts every read. */
export function readRequest(
    source: FeatureScope,
    interruptions: Set<() => void>,
    interrupted: () => void,
    documents: () => Iterable<LspDocument>
): LspReadRequest {
    const calls = new Set<() => void>();
    let active = true;
    const check = () => {
        if (!active) throw cancelledRequest();
    };
    function dispose() {
        active = false;
        interruptions.delete(interrupt);
        for (const cancel of calls) cancel();
        calls.clear();
    }
    function interrupt() {
        if (!active) return;
        dispose();
        interrupted();
    }
    function own<T extends { cancel: () => void; result: Promise<unknown> }>(call: T): T {
        if (!active) call.cancel();
        else calls.add(call.cancel);
        const finish = () => calls.delete(call.cancel);
        void call.result.then(finish, finish);
        return call;
    }
    const send: WireRequest = (method, params, timeoutMs) => {
        check();
        documents();
        return own(source[rawRequest](method, params, timeoutMs));
    };
    interruptions.add(interrupt);
    return Object.freeze({
        commandNames: source.commandNames,
        [rawRequest]: send,
        request: customRequest(send, source.getSnapshot, () => (active ? 0 : undefined)),
        requestDocument(method, document, params) {
            check();
            return own(source.requestDocument(method, document, params));
        },
        async flush() {
            check();
            await source.flush(Array.from(documents()));
            check();
        },
        dispose
    } satisfies LspReadRequest);
}
