import ts from "typescript-api";

/** @param {import("typescript-api").Node} node */
function visible(node) {
    const name = /** @type {import("typescript-api").NamedDeclaration} */ (node).name;
    return (
        !(
            ts.getCombinedModifierFlags(/** @type {import("typescript-api").Declaration} */ (node)) &
            (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)
        ) &&
        !(name && ts.isPrivateIdentifier(name)) &&
        !ts.getJSDocTags(node).some((tag) => tag.tagName.text === "internal")
    );
}

/** Verify the signatures hosts see through a package entry, without inspecting implementation bodies.
 * @param {import("typescript-api").Program} program
 * @param {Iterable<import("typescript-api").Symbol>} exports */
export function publicDeclarationIssues(program, exports) {
    const checker = program.getTypeChecker();
    /** @type {{node: import("typescript-api").Node, owner: string, message: string}[]} */
    const issues = [];
    /** @type {Set<import("typescript-api").Node>} */
    const checked = new Set();
    /** @type {Set<import("typescript-api").Node>} */
    const documented = new Set();
    const handles = new Set([
        "SaveTicket",
        "EditorCommands",
        "EditorKeymap",
        "DecorationLayers",
        "NavigationResult",
        "NavigationOrigin",
        "CapturedInsertion",
        "CapturedViewRequest",
        "CharacterWarningHighlights",
        "CompletionSnippet",
        "LineTokenizer"
    ]);
    for (const symbol of exports) {
        const owner = symbol.name;
        /** @param {import("typescript-api").Node} node */
        function signature(node) {
            if (checked.has(node) || !visible(node) || ts.isBlock(node)) return;
            checked.add(node);
            if (
                ts.isIndexedAccessTypeNode(node) ||
                ts.isTypeQueryNode(node) ||
                (ts.isTypeReferenceNode(node) && node.typeName.getText() === "ReturnType")
            ) {
                issues.push({ node, owner, message: "Give this expression a host-facing type." });
            }
            if (
                (ts.isFunctionDeclaration(node) ||
                    ts.isMethodDeclaration(node) ||
                    ts.isGetAccessor(node) ||
                    ts.isMethodSignature(node) ||
                    ts.isArrowFunction(node) ||
                    ts.isFunctionExpression(node)) &&
                !node.type
            ) {
                issues.push({ node, owner, message: "Declare the return type." });
            }
            if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isParameter(node)) {
                if (node.type) signature(node.type);
                else if (
                    node.initializer &&
                    (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
                ) {
                    signature(node.initializer);
                }
                return;
            }
            ts.forEachChild(node, signature);
        }
        for (const declaration of symbol.declarations ?? []) {
            signature(declaration);
            if (ts.isTypeAliasDeclaration(declaration)) {
                const rhs = declaration.type;
                if (
                    ts.isTypeLiteralNode(rhs) ||
                    (ts.isTypeReferenceNode(rhs) &&
                        rhs.typeName.getText() === "Readonly" &&
                        rhs.typeArguments?.[0] &&
                        ts.isTypeLiteralNode(rhs.typeArguments[0]))
                ) {
                    issues.push({ node: declaration, owner, message: "Use a named interface for a public record." });
                }
            }
            if (ts.isInterfaceDeclaration(declaration)) {
                for (const field of declaration.members) {
                    if (
                        ts.isPropertySignature(field) &&
                        !(ts.getCombinedModifierFlags(field) & ts.ModifierFlags.Readonly)
                    ) {
                        issues.push({ node: field, owner, message: "Make the public field readonly." });
                    }
                }
            }
        }
        if (!(symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Class | ts.SymbolFlags.TypeAlias))) continue;
        const type = checker.getDeclaredTypeOfSymbol(symbol);
        const members = checker.getPropertiesOfType(type);
        const handle = members.some(
            (member) =>
                ["dispose", "getSnapshot", "select", "apply", "open"].includes(member.name) &&
                member.declarations?.some(
                    (declaration) =>
                        checker.getTypeOfSymbolAtLocation(member, declaration).getCallSignatures().length > 0
                )
        );
        if (!handle && !handles.has(owner) && !owner.endsWith("Options")) continue;
        for (const member of members) {
            for (const declaration of member.declarations ?? []) {
                if (
                    !visible(declaration) ||
                    documented.has(declaration) ||
                    program.isSourceFileDefaultLibrary(declaration.getSourceFile())
                )
                    continue;
                documented.add(declaration);
                if (
                    member.name !== "dispose" &&
                    !ts.displayPartsToString(member.getDocumentationComment(checker)).trim()
                ) {
                    issues.push({ node: declaration, owner, message: `Document ${member.name}.` });
                }
            }
        }
    }
    return issues;
}
