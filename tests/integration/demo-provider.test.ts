import { featureScope } from "../../src/protocol/lsp-workspace.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openServerProject } from "../fixtures/demo/provider-server.ts";
import { demoSample } from "../../examples/demo/samples.ts";
import { Workspace } from "../../src/index.ts";
import { LspWorkspace } from "../../src/protocol/index.ts";
import { openWebSocketTransport } from "../../src/browser/index.ts";

test(
    "a real TypeScript server receives incremental edits and replays unsaved text on reconnect",
    { timeout: 30000 },
    async () => {
        const sample = demoSample("errors").files;
        const project = await openServerProject(sample);
        let owner: LspWorkspace | undefined;
        try {
            const comments = "\n// Example row".repeat(300);
            const workspace = new Workspace(),
                files = Object.entries(sample).map(([name, value]) => ({
                    name,
                    resource: workspace.createTextResource({
                        title: name,
                        key: { scope: "demo-test", resource: name, variant: "working" },
                        text: name === "main.ts" ? value + comments : value,
                        uri: new URL(name, project.rootUri + "/").href,
                        languageId: "typescript"
                    })
                }));
            owner = new LspWorkspace(workspace, {
                connect: () => openWebSocketTransport(project.endpoint),
                rootUri: project.rootUri,
                initializationOptions: project.initializationOptions,
                features: ["textDocument/hover", "textDocument/definition", "workspace/executeCommand"],
                schedule: (ms, callback) => {
                    const timer = setTimeout(callback, ms);
                    return () => clearTimeout(timer);
                }
            });
            const scope = owner[featureScope]();
            scope.setDocuments(files.map((file) => workspace.document(file.resource.documentId)));
            await scope.ensureConnected();
            const source = files.find((file) => file.name === "main.ts")!;
            const binding = scope.attachDocument(source.resource.documentId);
            const diagnostics = async () => {
                const result = await scope.requestCommand("typescript.tsserverRequest", [
                    "semanticDiagnosticsSync",
                    { file: fileURLToPath(new URL("main.ts", project.rootUri + "/")) },
                    { expectsResult: true, isAsync: false }
                ]).result;
                assert.ok(
                    result &&
                        typeof result === "object" &&
                        "success" in result &&
                        result.success === true &&
                        "body" in result &&
                        Array.isArray(result.body)
                );
                return result.body;
            };
            assert.match(JSON.stringify(await diagnostics()), /2551/);
            const captured = scope.synchronized(binding);
            assert.ok(captured);
            assert.ok(captured.isCurrent());
            const document = workspace.document(source.resource.documentId),
                from = document.text().indexOf("quanity");
            assert.ok(from > 0);
            const rows = [...document.text().matchAll(/Example row/g)].map(({ index }) => ({
                from: index,
                to: index + 11,
                insert: "Updated"
            }));
            assert.equal(rows.length, 300);
            workspace.edit({
                documentId: document.documentId,
                expectedRevision: document.revision,
                origin: "human",
                edits: [{ from, to: from + "quanity".length, insert: "quantity" }, ...rows]
            });
            await scope.flush();
            assert.equal(captured.isCurrent(), false);
            assert.doesNotMatch(JSON.stringify(await diagnostics()), /2551/);
            owner.disconnect();
            await scope.ensureConnected();
            assert.doesNotMatch(JSON.stringify(await diagnostics()), /2551/);
        } finally {
            owner?.dispose();
            await project.close();
        }
    }
);
