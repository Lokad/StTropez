import test from "node:test";
import assert from "node:assert/strict";
import { parseDocumentation } from "../src/core/documentation.ts";

const markdown = (value: string) => parseDocumentation([{ kind: "markdown", value }]);
const text = (value: string) => ({ kind: "text", value });
const paragraph = (value: string) => ({ kind: "paragraph", children: [text(value)] });

test("rules interrupt paragraphs and lists, while fenced rules stay literal", () => {
    assert.deepEqual(markdown("First\r\n---\r\nSecond"), [paragraph("First"), { kind: "rule" }, paragraph("Second")]);
    assert.deepEqual(markdown("- first\n* * *\n   _ _ ____  \n~~~\n---\n~~~"), [
        { kind: "list", start: null, items: [[text("first")]] },
        { kind: "rule" },
        { kind: "rule" },
        { kind: "code", value: "---", language: "" }
    ]);
    for (const literal of ["--", "    ---", "-_*", "--- suffix", "==="])
        assert.deepEqual(markdown(literal), [paragraph(literal)]);
});

test("hash headings keep their level, inline content and attached hashes", () => {
    assert.deepEqual(markdown("Before\n   ## **Mode**   ###  \n###### C#\nAfter"), [
        paragraph("Before"),
        { kind: "heading", level: 2, children: [{ kind: "strong", children: [text("Mode")] }] },
        { kind: "heading", level: 6, children: [text("C#")] },
        paragraph("After")
    ]);
    for (const literal of ["#", "#word", "####### title", "    # title"])
        assert.deepEqual(markdown(literal), [paragraph(literal)]);
});

test("quoted paragraphs end at unquoted text and use only inline formatting", () => {
    assert.deepEqual(markdown("Before\n>one\n> two\n>\n> *three*\n> > four\n> - five\nAfter"), [
        paragraph("Before"),
        {
            kind: "quote",
            paragraphs: [[text("one\ntwo")], [{ kind: "em", children: [text("three")] }, text("\n> four\n- five")]]
        },
        paragraph("After")
    ]);
});

test("documentation parsing preserves escapes, nested emphasis and unterminated fences", () => {
    const content = parseDocumentation([
        {
            kind: "markdown",
            value: "\\*literal\\* and **strong with _emphasis_ inside** and ``a ` b``.\n\n```ts\nUnclosed <tag>\n"
        }
    ]);
    assert.deepEqual(content, [
        {
            kind: "paragraph",
            children: [
                { kind: "text", value: "*literal* and " },
                {
                    kind: "strong",
                    children: [
                        { kind: "text", value: "strong with " },
                        { kind: "em", children: [{ kind: "text", value: "emphasis" }] },
                        { kind: "text", value: " inside" }
                    ]
                },
                { kind: "text", value: " and " },
                { kind: "code", value: "a ` b" },
                { kind: "text", value: "." }
            ]
        },
        { kind: "code", value: "Unclosed <tag>\n", language: "ts" }
    ]);
});
