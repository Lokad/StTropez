import type { LspDocumentOwner } from "./lsp-client.ts";
import { executeCommandMethod } from "./lsp-methods.ts";
import { asError, cancelledRequest, throwStaleRequest, jsonSnapshot } from "./wire.ts";
import type { DocumentSnapshot } from "../core/workspace.ts";
import type { JsonValue } from "./wire.ts";
import { decodeLspApplyEdit, lspApplyEditUris } from "./lsp-features.ts";
import { createLspTargets } from "./lsp-targets.ts";
import type { LspApplyEdit, LspApplyEditResult } from "./lsp-features.ts";
import type { LspCommandCall, LspDocument, LspRequestContext } from "./lsp-session.ts";
import { beginReadRequest, type LspPrepare, type LspWorkspaceScope } from "./lsp-workspace.ts";
import { commandArguments, type LspCommand } from "./lsp-command-value.ts";

export type LspCommandScope = Readonly<{ snapshots: () => readonly DocumentSnapshot[]; isCurrent: () => boolean;
    prepare?: () => void; review: (request: LspApplyEdit, context: LspRequestContext) => Promise<LspApplyEditResult> }>;
export type LspCommandReceipt = Readonly<{ value: JsonValue; decision: LspApplyEditResult | undefined }>;
export interface LspHostCommandContext {
    readonly snapshots: () => readonly DocumentSnapshot[];
    readonly isCurrent: () => boolean;
    readonly onCancel: (listener: () => void) => () => void;
    /** LSP ApplyWorkspaceEditParams, validated through the same captured edit policy as server requests. */
    readonly applyEdit: (request: unknown) => Promise<LspApplyEditResult>;
}
export type LspCommandRoute = Readonly<{ kind: "server"; isCurrent?: () => boolean } | { kind: "host"; isCurrent?: () => boolean;
    run: (invocation: LspCommand, context: LspHostCommandContext) => JsonValue | Promise<JsonValue> }>;
/** Called once for each captured invocation. Null denies it; no policy retains advertised server commands. */
export type LspCommandPolicy = (invocation: LspCommand) => LspCommandRoute | null;

export type LspCommandRunner = Readonly<{
    sync: (scope: LspCommandScope, prepare?: LspPrepare) => Promise<void>; isCurrent: () => boolean; cancel: () => void; dispose: () => void;
    run: (command: string, args: readonly JsonValue[], scope: LspCommandScope, allowEdits?: boolean) => Promise<LspCommandReceipt>;
    runAuthorized: (invocation: LspCommand, scope: LspCommandScope, route: LspCommandRoute) => Promise<LspCommandReceipt>;
    metrics: () => Readonly<{ received: number; refused: number }>;
}>;

/** One confirmed command per session. The host owns decisions and every document mutation. */
export const createLspCommandRunner: (session: LspWorkspaceScope, notify?: () => void) => LspCommandRunner = commandRunner;

export function commandRunner(session: LspWorkspaceScope, notify: () => void = () => {},
    bind = session.setDocuments, prepare?: LspDocumentOwner["prepare"]): LspCommandRunner {
    type Active = { scope: LspCommandScope; documents: readonly LspDocument[]; route: LspCommandRoute; allowEdits: boolean; epoch: number; generation: number; call?: LspCommandCall<JsonValue>; decision?: LspApplyEditResult };
    const invalidations = new Set<() => void>(); let disposed = false, incoming = false, active: Active | undefined, received = 0, refused = 0;
    const current = (op: Active) => {
        const state = session.getSnapshot();
        return !disposed && active === op && state.phase === "ready" && state.epoch === op.epoch
            && state.registrationVersion(executeCommandMethod) === op.generation
            && (op.route.isCurrent?.() ?? true) && (op.call?.isCurrent() ?? true);
    };
    const capturedProject = (op: Active) => current(op) && op.scope.isCurrent();
    const changed = () => { for (const invalid of [...invalidations]) invalid(); notify(); };
    function requestContext(id: LspRequestContext["id"], epoch: number, isCurrent: () => boolean,
        parent?: LspRequestContext["onCancel"]): LspRequestContext {
        return Object.freeze<LspRequestContext>({ id, epoch, isCurrent, get cancelled() { return !isCurrent(); },
            onCancel(listener) {
                const check = () => {
                    if (!isCurrent() && invalidations.delete(check)) {
                        void Promise.resolve().then(listener).catch(session.reportError);
                    }
                };
                invalidations.add(check);
                const stop = parent?.(check);
                check();
                return () => { invalidations.delete(check); stop?.(); };
            }
        });
    }
    const synchronize = async (scope: LspCommandScope, prepare?: LspPrepare) => {
        const start = session.getSnapshot();
        const check = () => {
            const now = session.getSnapshot();
            if (disposed || !scope.isCurrent() || start.phase === "ready" && (now.phase !== "ready" || now.epoch !== start.epoch))
                throwStaleRequest();
        };
        check();
        const documents = Array.from(bind(scope.snapshots()).values());
        await session.flush(documents);
        check();
        if (prepare) { await prepare(session); check(); }
        return documents;
    };
    const apply = async (op: Active, value: unknown, context: LspRequestContext): Promise<LspApplyEditResult> => {
        received++; const no = (reason: string) => { refused++; const decision = Object.freeze({ applied: false, failureReason: reason.slice(0, 1024) });
            if (active === op && op.decision?.applied !== false) op.decision = decision; return decision; };
        if (!op.allowEdits || incoming || !capturedProject(op)) return no("No available captured edit-review intent.");
        incoming = true;
        let targets: ReturnType<typeof createLspTargets> | undefined;
        try {
            const captures = session.captureProject(executeCommandMethod, op.documents);
            const isCurrent = () => context.isCurrent() && capturedProject(op);
            const capturedContext = requestContext(context.id, context.epoch, isCurrent, context.onCancel);
            targets = createLspTargets(captures, session.resolveTarget, { source: null, reportError: session.reportError,
                isCurrent: capturedContext.isCurrent, onCancel: capturedContext.onCancel });
            await targets.resolve(lspApplyEditUris(value), "edit");
            const request = decodeLspApplyEdit(value, targets.get);
            const decision = await op.scope.review(request, capturedContext);
            if (op.decision?.applied !== false) op.decision = decision;
            if (decision.applied && current(op)) { try { op.documents = await synchronize(op.scope); } catch { /* A committed edit is never retried or reported as unapplied. */ } }
            return decision;
        } catch (error) { return no(asError(error, "Invalid workspace edit request.").message); }
        finally { targets?.dispose(); incoming = false; changed(); }
    };
    const stopState = session.subscribe(changed);
    const run = async (invocation: LspCommand, scope: LspCommandScope, route: LspCommandRoute, allowEdits: boolean): Promise<LspCommandReceipt> => {
        if (disposed || active || !scope.isCurrent() || !(route.isCurrent?.() ?? true)) throwStaleRequest();
        const captured = Object.freeze({ ...invocation, arguments: commandArguments(invocation.arguments) });
        const state = session.getSnapshot();
        const op: Active = { scope, documents: [], route, allowEdits, epoch: state.epoch, generation: state.registrationVersion(executeCommandMethod) };
        const reservation = session.reserveCommand(route.kind === "server" ? (value, context) => apply(op, value, context) : undefined);
        active = op;
        let stopCancel = () => {};
        try {
            scope.prepare?.();
            op.documents = await synchronize(scope);
            if (!capturedProject(op) || !reservation.isCurrent()) throwStaleRequest();
            let value: JsonValue;
            if (route.kind === "server") {
                if (prepare) {
                    const context = requestContext("prepare-command", op.epoch, () => capturedProject(op) && reservation.isCurrent());
                    let cancel!: () => void;
                    const retired = new Promise<never>((_, reject) => { cancel = () => reject(cancelledRequest()); });
                    const wire = session[beginReadRequest](cancel, () => op.documents);
                    stopCancel = context.onCancel(cancel);
                    try { await Promise.race([prepare(executeCommandMethod, wire), retired]); }
                    finally { wire.dispose(); stopCancel(); }
                    if (!context.isCurrent()) throwStaleRequest();
                }
                op.call = reservation.requestCommand(captured.command, captured.arguments, 120000, { command: captured.command, arguments: captured.arguments,
                    isCurrent: route.isCurrent ?? (() => true) });
                value = await op.call.result;
            } else {
                const isCurrent = () => capturedProject(op) && reservation.isCurrent();
                const context = requestContext("host-command", op.epoch, isCurrent);
                const { onCancel } = context;
                const cancelled = new Promise<never>((_resolve, reject) => { stopCancel = onCancel(() => reject(cancelledRequest())); });
                value = jsonSnapshot(await Promise.race([Promise.resolve().then(() => {
                    if (!isCurrent()) throwStaleRequest();
                    return route.run(captured, Object.freeze<LspHostCommandContext>({ snapshots: () => Object.freeze([...scope.snapshots()]), isCurrent, onCancel,
                        applyEdit: request => apply(op, request, context) }));
                }), cancelled]));
            }
            if (!capturedProject(op)) throwStaleRequest();
            return Object.freeze({ value, decision: op.decision });
        } finally { stopCancel(); op.call?.cancel(); reservation.dispose(); if (active === op) active = undefined; changed(); }
    };
    return Object.freeze({ sync: async (scope, prepare) => { await synchronize(scope, prepare); }, isCurrent: () => !disposed && (!active || current(active)),
        cancel: () => { const op = active; if (!op) return; op.call?.cancel(); if (active === op) active = undefined; changed(); },
        run: (command, args, scope, allowEdits = true) => run({ title: command, command, arguments: args }, scope,
            { kind: "server", isCurrent: () => session.commandNames().includes(command) }, allowEdits),
        runAuthorized: (invocation: LspCommand, scope: LspCommandScope, route: LspCommandRoute) => run(invocation, scope, Object.freeze({ ...route }), true),
        metrics: () => Object.freeze({ received, refused }),
        dispose: () => { if (disposed) return; disposed = true; stopState(); active?.call?.cancel(); changed(); invalidations.clear(); } });
}
