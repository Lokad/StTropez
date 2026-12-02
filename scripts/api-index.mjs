import { relative, resolve } from "node:path";
import ts from "typescript-api";
import { libraryModules } from "./library-entries.mjs";
import { publicDeclarationIssues } from "./public-declarations.mjs";

export const apiIndexPath = "docs/api.md";

// A runtime export needs a handbook page that tells a host when to use it.
const handbook = new Map(
    Object.entries({
        "Text model": [
            "text-model",
            "TextBuffer",
            "textDifference",
            "bufferDifference",
            "anchoredRange",
            "composePositionMaps"
        ],
        Workspace: ["workspace", "Workspace", "runSaveBatch", "captureViewRequest"],
        "Character warnings": ["unicode", "characterWarningLabel"],
        Editor: ["editor", "mountTextEditor", "editRefusedEvent", "inputConflictEvent", "isEditorIdle"],
        Find: ["search", "mountFindBar"],
        Comparison: ["comparison", "mountTextComparison"],
        "Language features": [
            "language-features",
            "attachEditorLanguage",
            "diagnosticDecoration",
            "createNavigationHistory",
            "decodeLspDiagnostics",
            "lspRangeOffsets"
        ],
        "Language server": [
            "language-server",
            "openWebSocketTransport",
            "BrowserLspWorkspace",
            "LspWorkspace",
            "JsonRpcConnection",
            "createRpcTransportPair",
            "LspLineIndex",
            "ProtocolDecodeError",
            "RpcError"
        ],
        Folding: ["folding", "createLspFoldingClient"]
    }).flatMap(([title, [page, ...names]]) =>
        names.map((name) => /** @type {const} */ ([name, `[${title}](${page}.md)`]))
    )
);

/** @param {string} root */
export function renderApiIndex(root) {
    const program = ts.createProgram(
        libraryModules.map((entry) => resolve(root, entry.source)),
        {
            module: ts.ModuleKind.NodeNext,
            allowImportingTsExtensions: true,
            noEmit: true,
            strict: true,
            types: []
        }
    );
    const checker = program.getTypeChecker();
    const contracts = new Set();
    const lines = [
        "# Public API index",
        "",
        "These are the runtime exports. Each entry’s declarations also list its public types."
    ];
    for (const { specifier, source, types } of libraryModules) {
        const file = program.getSourceFile(resolve(root, source));
        const entry = file && checker.getSymbolAtLocation(file);
        if (!entry) throw new Error(`Cannot read exports from ${source}.`);
        lines.push(
            "",
            `## \`${specifier}\``,
            "",
            `Declarations start at \`${types}\` in the assets directory.`,
            "",
            "| Export | Handbook |",
            "| --- | --- |"
        );
        const symbols = checker.getExportsOfModule(entry).sort((a, b) => a.name.localeCompare(b.name, "en"));
        for (const symbol of symbols) {
            const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
            contracts.add(target);
            if (!(target.flags & ts.SymbolFlags.Value) || symbol.declarations?.some(ts.isTypeOnlyExportDeclaration))
                continue;
            const page = handbook.get(symbol.name);
            if (!page) throw new Error(`Which handbook page describes ${specifier} export ${symbol.name}?`);
            lines.push(`| \`${symbol.name}\` | ${page} |`);
        }
    }
    const issues = publicDeclarationIssues(program, contracts);
    if (issues.length) {
        throw new Error(
            issues
                .map(({ node, owner, message }) => {
                    const file = node.getSourceFile();
                    const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
                    return `${relative(root, file.fileName)}:${line} ${owner}: ${message}`;
                })
                .join("\n")
        );
    }
    return lines.join("\n") + "\n";
}
