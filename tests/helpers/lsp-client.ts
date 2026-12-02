import { languagePeer, settled } from "./lsp-peer.ts";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { LspTargetResolver, LspWorkspaceOptions } from "../../src/protocol/index.ts";

import { Workspace } from "../../src/index.ts";

import * as protocol from "../../src/protocol/index.ts";
export { protocol, settled };
// Only positive deadlines are manual. Zero-delay synchronization still gets a real turn.
export function deadlineClock(timeoutMs: number) {
    const deadlines = new Map<() => void, number>();
    const options = {
        rpc: { timeoutMs },
        schedule(ms: number, fire: () => void) {
            if (ms === 0) {
                const timer = setTimeout(fire, 0);
                return () => clearTimeout(timer);
            }
            deadlines.set(fire, ms);
            return () => {
                deadlines.delete(fire);
            };
        }
    };
    return {
        options,
        expire() {
            assert.ok(deadlines.size, "No deadline on the provider scheduler");
            assert.ok([...deadlines.values()].every((ms) => ms === timeoutMs));
            deadlines.keys().next().value!();
        }
    };
}
export function clientFixture(
    t: TestContext,
    connect?: () => Promise<void>,
    resolveTarget?: LspTargetResolver,
    options?: Partial<Pick<LspWorkspaceOptions, "now" | "schedule" | "maxScopes" | "applyEdit" | "rpc">>
) {
    const workspace = new Workspace();
    const source = workspace.createTextResource({
        title: "Source",
        key: { scope: "public-client", resource: "source", variant: "working" },
        text: "alpha beta",
        uri: "generic:source",
        languageId: "generic"
    });
    const other = workspace.createTextResource({
        title: "Other",
        key: { scope: "public-client", resource: "other", variant: "working" },
        text: "gamma delta",
        uri: "generic:other",
        languageId: "generic"
    });
    const timers = new Set<ReturnType<typeof setTimeout>>(),
        errors: string[] = [];
    const { wire, rpc: peer } = languagePeer({
        positionEncoding: "utf-16",
        textDocumentSync: 2,
        hoverProvider: true,
        definitionProvider: true,
        referencesProvider: true,
        renameProvider: true,
        completionProvider: { resolveProvider: true, allCommitCharacters: [";"] },
        codeActionProvider: { resolveProvider: true },
        foldingRangeProvider: true,
        documentHighlightProvider: true,
        signatureHelpProvider: {},
        documentLinkProvider: { resolveProvider: true },
        colorProvider: true,
        executeCommandProvider: { commands: ["fixture.command"] }
    });
    const transport = wire.left;
    peer.onRequest("textDocument/hover", () => ({ contents: "captured hover" }));
    peer.onRequest("textDocument/definition", () => []);
    peer.onRequest("textDocument/rename", () => ({}));
    peer.onRequest("textDocument/codeAction", () => []);
    peer.onRequest("workspace/executeCommand", () => null);
    peer.listen();
    const provider = new protocol.LspWorkspace(workspace, {
        ...(resolveTarget ? { resolveTarget } : {}),
        applyEdit: true,
        connect: async () => {
            await connect?.();
            return transport;
        },
        schedule: (ms, callback) => {
            const timer = setTimeout(() => {
                timers.delete(timer);
                callback();
            }, ms);
            timers.add(timer);
            return () => {
                clearTimeout(timer);
                timers.delete(timer);
            };
        },
        ...options,
        onError: (error) => errors.push(error.message)
    });
    t.after(async () => {
        provider.dispose();
        await settled();
        peer.dispose();
        transport.dispose();
        for (const timer of timers) clearTimeout(timer);
        assert.deepEqual(errors, []);
    });
    const document = () => workspace.document(source.documentId);
    return {
        workspace,
        source,
        other,
        provider,
        peer,
        document,
        errors,
        sent: (method: string) => wire.messages[0].filter((packet) => packet.method === method),
        edit: () => {
            const doc = document();
            return workspace.edit({
                documentId: doc.documentId,
                expectedRevision: doc.revision,
                edits: [{ from: 0, to: 0, insert: "prefix " }],
                origin: "human"
            });
        }
    };
}
