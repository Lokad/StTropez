import { rawRequest } from "../../../src/protocol/lsp-scope-requests.ts";
import {
    featureScope,
    type FeatureScope,
    beginReadRequest,
    type LspReadRequest
} from "../../../src/protocol/lsp-workspace.ts";
import { BrowserLspWorkspace, type BrowserLspWorkspaceOptions } from "../../../src/browser/index.ts";
import type { JsonValue, LspDocumentFeature, LspScopeAccess } from "../../../src/protocol/index.ts";
import type { Workspace } from "../../../src/index.ts";

const commandKey = (command: string) => `workspace/executeCommand:${command}`;

/** Development-peer policy travels with its request, never in connection-wide configuration. */
export class FixtureLspWorkspace extends BrowserLspWorkspace {
    private readonly preparations = new WeakMap<
        LspScopeAccess,
        (method: string, policy: JsonValue, replacePending: boolean) => void
    >();
    private readonly sendCommand: <T>(command: string, policy: JsonValue | undefined, send: () => T) => T;

    constructor(workspace: Workspace, options: BrowserLspWorkspaceOptions) {
        let commandPolicy: { command: string; policy: JsonValue } | undefined;
        super(workspace, {
            ...options,
            connect: async (signal) => {
                const transport = await options.connect(signal);
                return {
                    subscribe: (listener) => transport.subscribe(listener),
                    dispose: () => transport.dispose(),
                    send: (message) => {
                        if (commandPolicy) {
                            const value = JSON.parse(message);
                            if (
                                value.method === "workspace/executeCommand" &&
                                value.params?.command === commandPolicy.command
                            ) {
                                transport.send(
                                    JSON.stringify({
                                        ...value,
                                        params: { ...value.params, _fixture: commandPolicy.policy }
                                    })
                                );
                                return;
                            }
                        }
                        transport.send(message);
                    }
                };
            }
        });
        this.sendCommand = (command, policy, send) => {
            // requestCommand authorizes and sends synchronously. Preserve its arguments exactly;
            // decorate only this fixture's wire envelope during that captured invocation.
            const previous = commandPolicy;
            commandPolicy = policy === undefined ? undefined : { command, policy };
            try {
                return send();
            } finally {
                commandPolicy = previous;
            }
        };
    }

    /** Call synchronously inside the feature's preparation hook, before any optional await. */
    prepareRequest(
        scope: LspScopeAccess,
        method: LspDocumentFeature | "codeAction/resolve",
        policy: Readonly<Record<string, JsonValue>>,
        options: Readonly<{ replacePending?: boolean }> = {}
    ): Promise<void> {
        return this.prepare(scope, method, policy, options.replacePending === true);
    }
    prepareCommand(scope: LspScopeAccess, command: string, policy: Readonly<Record<string, JsonValue>>): Promise<void> {
        return this.prepare(scope, commandKey(command), policy, false);
    }
    private async prepare(
        scope: LspScopeAccess,
        method: string,
        policy: Readonly<Record<string, JsonValue>>,
        replacePending: boolean
    ): Promise<void> {
        const prepare = this.preparations.get(scope);
        if (!prepare) throw new Error("Request policy requires a live scope from this fixture workspace.");
        prepare(method, structuredClone(policy), replacePending);
    }

    override [featureScope](): FeatureScope {
        const scope = super[featureScope]();
        return this.wrap(scope, (take, clear) => {
            const wrapCommand =
                (send: FeatureScope["requestCommand"]): typeof send =>
                (command, ...args) =>
                    this.sendCommand(command, take(commandKey(command)), () => send(command, ...args));
            return {
                [beginReadRequest]: (interrupted, documents) =>
                    this.wrap(scope[beginReadRequest](interrupted, documents)),
                requestCommand: wrapCommand(scope.requestCommand),
                reserveCommand: (applyEdit) => {
                    const reservation = scope.reserveCommand(applyEdit);
                    return { ...reservation, requestCommand: wrapCommand(reservation.requestCommand) };
                },
                cancel: () => {
                    clear();
                    scope.cancel();
                }
            };
        });
    }

    private wrap<T extends LspReadRequest>(
        scope: T,
        extra?: (take: (method: string) => JsonValue | undefined, clear: () => void) => Partial<T>
    ): T {
        let pending: { method: string; policy: JsonValue } | undefined;
        const take = (method: string) => {
            if (pending?.method !== method) return undefined;
            const policy = pending.policy;
            pending = undefined;
            return policy;
        };
        const wrapped: T = Object.freeze({
            ...scope,
            ...extra?.(take, () => {
                pending = undefined;
            }),
            requestDocument: (...[method, document, params]: Parameters<LspReadRequest["requestDocument"]>) => {
                // Take the policy before synchronization can yield to another request.
                const policy = take(method);
                return scope.requestDocument(method, document, (index, snapshot, capture) => ({
                    ...params(index, snapshot, capture),
                    ...(policy === undefined ? {} : { _fixture: policy })
                }));
            },
            [rawRequest]: (...[method, params, timeoutMs]: Parameters<LspReadRequest[typeof rawRequest]>) => {
                const policy = take(method);
                if (policy === undefined) return scope[rawRequest](method, params, timeoutMs);
                if (!params || typeof params !== "object" || Array.isArray(params))
                    throw new Error("Fixture policy requires named request parameters.");
                return scope[rawRequest](method, { ...params, _fixture: policy }, timeoutMs);
            },
            dispose: (): void => {
                pending = undefined;
                this.preparations.delete(wrapped);
                scope.dispose();
            }
        });
        this.preparations.set(wrapped, (method, policy, replacePending) => {
            // Only the latest-intent owner may replace an abandoned policy for the same method.
            if (pending && (!replacePending || pending.method !== method))
                throw new Error("A fixture request already owns this scope's pending policy.");
            pending = { method, policy };
        });
        return wrapped;
    }
}
