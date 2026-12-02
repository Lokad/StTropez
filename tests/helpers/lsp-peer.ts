import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import {
    TextDocument,
    type InitializeParams,
    type InitializeResult,
    type DidOpenTextDocumentParams,
    type DidChangeTextDocumentParams,
    type DidCloseTextDocumentParams
} from "vscode-languageserver-protocol/node.js";
import { referencePeer } from "../fixtures/protocol/reference-peer.ts";
import { channel } from "./rpc-channel.ts";

export async function settled() {
    await setImmediate();
    await setImmediate();
}

export function languagePeer(capabilities: InitializeResult["capabilities"]) {
    const wire = channel(),
        rpc = referencePeer(wire.right);
    const documents = new Map<string, TextDocument>();
    const events: { method: string; uri?: string }[] = [],
        changes: DidChangeTextDocumentParams[] = [];
    let initialize: InitializeParams | undefined;
    rpc.onRequest("initialize", (params: InitializeParams) => {
        initialize = params;
        events.push({ method: "initialize" });
        return { capabilities };
    });
    rpc.onNotification("initialized", () => {
        events.push({ method: "initialized" });
    });
    rpc.onRequest("shutdown", () => {
        events.push({ method: "shutdown" });
        return null;
    });
    rpc.onNotification("exit", () => {
        events.push({ method: "exit" });
    });
    rpc.onNotification("textDocument/didOpen", ({ textDocument: doc }: DidOpenTextDocumentParams) => {
        assert.ok(events.some((event) => event.method === "initialized"));
        assert.ok(!documents.has(doc.uri));
        documents.set(doc.uri, TextDocument.create(doc.uri, doc.languageId, doc.version, doc.text));
        events.push({ method: "open", uri: doc.uri });
    });
    rpc.onNotification("textDocument/didChange", (params: DidChangeTextDocumentParams) => {
        const { uri, version } = params.textDocument;
        const before = documents.get(uri);
        assert.ok(before && version > before.version);
        let current = before;
        for (const change of params.contentChanges) {
            assert.ok("range" in change, "Expected incremental synchronization");
            const text = TextDocument.applyEdits(current, [{ range: change.range, newText: change.text }]);
            current = TextDocument.create(uri, before.languageId, version, text);
        }
        documents.set(
            uri,
            current === before ? TextDocument.create(uri, before.languageId, version, before.getText()) : current
        );
        changes.push(params);
        events.push({ method: "change", uri });
    });
    rpc.onNotification("textDocument/didClose", ({ textDocument: { uri } }: DidCloseTextDocumentParams) => {
        assert.ok(documents.delete(uri));
        events.push({ method: "close", uri });
    });
    return {
        rpc,
        wire,
        documents,
        events,
        changes,
        initialize: () => initialize,
        get sent() {
            return wire.messages[0].flatMap((packet) => (packet.method ? [packet.method] : []));
        }
    };
}
