import { featureScope } from "../../src/protocol/lsp-workspace.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { Workspace } from "../../src/core/workspace.ts";
import { LspWorkspace, type RpcScheduler, type RpcTransport } from "../../src/protocol/index.ts";

import { documentationExamples, compileDocumentation } from "../../scripts/check-docs.mjs";
import { parseDocumentation, auditPage, auditLinks } from "../../scripts/documentation-audit.mjs";

test("documentation examples preserve source lines and fence boundaries", () => {
    const markdown = [
        "# Guide",
        "",
        "````markdown",
        "```ts",
        "not an example",
        "```",
        "````",
        "",
        "  ~~~typescript",
        "  export const value = 1;",
        "  ~~~~",
        "",
        "```tsx",
        "export const text = 'literal';",
        "```"
    ].join("\r\n");
    assert.deepEqual(documentationExamples("docs/example.md", markdown), [
        { path: "docs/example.md", line: 10, language: "typescript", code: "export const value = 1;" },
        { path: "docs/example.md", line: 14, language: "tsx", code: "export const text = 'literal';" }
    ]);
    assert.throws(
        () => documentationExamples("docs/example.md", "# Guide\n```ts\nconst x = 1;\n~~~/"),
        /example.md:2: Unclosed/
    );
    assert.deepEqual(
        documentationExamples(
            "nested.md",
            "> ```ts\n> export const quoted = 1;\n> ```\n\n- Item\n\n  ~~~ts\n  export const listed = 2;\n  ~~~"
        ),
        [
            { path: "nested.md", line: 2, language: "ts", code: "export const quoted = 1;" },
            { path: "nested.md", line: 8, language: "ts", code: "export const listed = 2;" }
        ]
    );
    assert.throws(() => documentationExamples("nested.md", "> ```ts\n> const x = 1;"), /nested.md:1: Unclosed/);
    assert.throws(() => documentationExamples("indented.md", "```sh\nvalue\n    ```"), /indented.md:1: Unclosed/);
    assert.deepEqual(documentationExamples("outer.md", "````sh\n    ````\n````"), []);
});

test("documentation links resolve rendered headings, references and repository paths without interpreting example assets", async () => {
    const contents: Record<string, string> = {
        "docs/guide.md": [
            "# Guide",
            "[one](target%20page.md#héllo-code)",
            "[two][heading]",
            "![image](../images/icon.svg)",
            "[custom](target%20page.md#custom)",
            "[source](../src/code.ts#L2-L3)",
            "[directory](../src/)",
            "[root](../)",
            "`browser/index.js` and `protocol/index.d.ts`",
            "```md",
            "[fake](absent.md)",
            "```",
            "[heading]: target%20page.md#héllo-code-1"
        ].join("\n"),
        "docs/target page.md": '# Héllo *`code`*\n\nHéllo **code**\n================\n\n<a id="custom"></a>\n',
        "images/icon.svg": "<svg/>",
        "src/code.ts": "one\ntwo\nthree",
        "README.md": "# Project"
    };
    const files = new Set(Object.keys(contents)),
        read = async (path: string) => {
            if (!(path in contents)) throw new Error("missing");
            return contents[path]!;
        };
    const good = parseDocumentation("docs/guide.md", contents["docs/guide.md"]!);
    assert.deepEqual(await auditLinks([good], files, read), []);
    const broken = parseDocumentation(
        "docs/guide.md",
        [
            "[missing](missing.md)",
            "[anchor](target%20page.md#missing)",
            "[ignored](../artifacts/run.md)",
            "[escape](../../outside.md)",
            "[absolute](/docs/guide.md)",
            "[encoding](bad%ZZ.md)",
            "[line](../src/code.ts#L4)",
            "[deleted](../deleted.md)",
            "[local](file:///C:/private.txt)"
        ].join("\n")
    );
    files.add("deleted.md");
    const issues = await auditLinks([broken], files, read);
    assert.deepEqual(
        issues.map((issue) => [issue.path, issue.line, issue.code]),
        Array.from({ length: 9 }, (_, i) => ["docs/guide.md", i + 1, "link"])
    );
    assert.match(issues[2]!.message, /missing or ignored/);
    assert.match(issues[7]!.message, /working tree/);
    const html = parseDocumentation("html.md", '<!-- comment --><a href="missing.md">hidden link</a><!-- comment -->');
    assert.equal(html.diagnostics[0]?.code, "html");
});

test("documentation policy checks examples and authored prose while retaining real identifiers and commands", () => {
    const valid =
        "# API\n\nPurpose.\n\n## Mount an editor\n\n```ts\nexport const now = 'pilot';\n```\n\n## Contract\n\n`mountTextEditor`, `?language=lsp`, `bench:comparison` and `now` keep their names.\nThe budget is 4 ms; F12 opens developer tools.\n\n## Disposal\n\nDispose resources.";
    assert.deepEqual(auditPage(parseDocumentation("docs/api.md", valid), { api: true }), []);
    const prose = parseDocumentation(
        "docs/api.md",
        "# API\n\nThe operation\nprevi**ous**ly returned data.\n\nM3 delivered 12 tests passed on 2026-11-16 at commit abc1234."
    );
    const issues = auditPage(prose);
    assert.equal(issues.length, 5);
    assert.deepEqual(
        issues.map((issue) => issue.line),
        [4, 6, 6, 6, 6]
    );
    assert.equal(auditPage(prose, { vocabulary: false }).length, 0);
    assert.deepEqual(
        auditPage(parseDocumentation("docs/api.md", "# API"), { api: true }).map((issue) => issue.code),
        ["example"]
    );
});

test("documentation compiler rejects private imports and reports invalid public API calls at Markdown lines", async () => {
    const path = "docs/broken-example.md";
    await assert.rejects(
        compileDocumentation([
            { path, line: 8, language: "ts", code: "// syntax error on the next line\nexport const broken = ;" }
        ]),
        /broken-example.md:9: Invalid module syntax/
    );
    await assert.rejects(
        compileDocumentation([
            {
                path,
                line: 8,
                language: "ts",
                code: 'import { Workspace } from "../../src/index.ts";\nexport const workspace = new Workspace();'
            }
        ]),
        /broken-example.md:8: Import .*public entry point/
    );
    const tutorial = documentationExamples(
        "docs/tutorial.md",
        [
            "```js file=app.js",
            'import { twice } from "./helper.js";',
            "const count = twice(2);",
            "```",
            "```js file=helper.js",
            "/** @param {number} n */",
            "export const twice = n => 2 * n;",
            "```",
            "```js file=app.js",
            "count.toUpperCase();",
            "```"
        ].join("\n")
    );
    const result = await compileDocumentation([
        ...tutorial,
        {
            path,
            line: 8,
            language: "ts",
            code: 'import { textDifference } from "sttropez";\nexport const broken = textDifference(42, "query");'
        }
    ]);
    assert.equal(result.success, false);
    assert.match(result.output, /docs\/broken-example\.md\(9,\d+\): error TS2345/);
    assert.match(result.output, /TextBuffer/);
    assert.match(
        result.output,
        /docs\/tutorial\.md\(10,\d+\): error TS\d+: Property 'toUpperCase' does not exist on type 'number'/
    );
    assert.doesNotMatch(result.output, /Cannot find module|artifacts[\\/]docs-check/);
});

test("the handbook provider opens a document and serves hover and completion", async () => {
    const path = "docs/language-server.md";
    const markdown = await readFile(new URL("../../" + path, import.meta.url), "utf8");
    const example = documentationExamples(path, markdown).find((block) =>
        block.code.includes("function localProvider(")
    );
    assert.ok(example);
    const module = stripTypeScriptTypes(example.code).replaceAll(
        '"sttropez/protocol"',
        JSON.stringify(new URL("../../src/protocol/index.ts", import.meta.url).href)
    );
    const { localProvider } = (await import("data:text/javascript," + encodeURIComponent(module))) as {
        localProvider(schedule: RpcScheduler): { transport: RpcTransport; dispose(): void };
    };
    const schedule: RpcScheduler = (delay, run) => {
        const timer = setTimeout(run, delay);
        return () => clearTimeout(timer);
    };
    const peer = localProvider(schedule);
    const workspace = new Workspace();
    const file = workspace.createTextResource({
        title: "sample",
        key: { scope: "test", resource: "sample", variant: "working" },
        text: "sample",
        uri: "file:///sample.ts",
        languageId: "typescript"
    });
    const provider = new LspWorkspace(workspace, { schedule, connect: async () => peer.transport });
    try {
        const scope = provider[featureScope]();
        const document = scope.attachDocument(file.documentId);
        await scope.ensureConnected();
        const reply = await scope.requestDocument("textDocument/hover", document, (index) => ({
            position: index.at(0)
        })).result;
        assert.deepEqual(reply, { contents: "Inserts an unchecked task." });
        const suggestions = await scope.requestDocument("textDocument/completion", document, (index) => ({
            position: index.at(0)
        })).result;
        assert.deepEqual(suggestions, [{ label: "New task", insertText: "- [ ] " }]);
    } finally {
        provider.dispose();
        peer.dispose();
        workspace.release(file.documentId);
    }
});
