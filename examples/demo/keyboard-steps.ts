export type TraceKey = {
    target: "editor" | "plain";
    type: string;
    key?: string;
    code?: string;
    ctrlKey?: boolean;
    altKey?: boolean;
    altGraph?: boolean;
};

export type SampleState = {
    text: string;
    anchor: number;
    head: number;
    folded: boolean;
    quickFix: boolean;
    plain: string;
    plainAnchor: number;
    plainHead: number;
};

export type KeyboardStep = {
    id: string;
    prompt: string;
    expected: string;
    seed?: string;
    selection?: [number, number];
    folded?: boolean;
    plain?: "compare" | "clipboard";
    matches(state: SampleState, events: readonly TraceKey[]): boolean;
};

export function keyboardSteps(layout: string): KeyboardStep[] {
    const french = layout === "French AZERTY";
    const international = layout === "US International";
    const dead = french || international;
    const accent = french ? "the ^ key" : "Shift+6";
    const chord = (us: string, fr: string) => (french ? fr : us);
    const block = "function price() {\r\n  return 2;\r\n}";
    const clipboard = "one\r\ntwo";
    const steps: KeyboardStep[] = [];
    function typing(id: string, prompt: string, text: string, caret = text.length, requireAltGr = false) {
        steps.push({
            id,
            prompt,
            expected: `Text: ${JSON.stringify(text)}. Caret at ${caret}.`,
            matches: (s, events) =>
                s.text === text &&
                s.head === caret &&
                s.anchor === caret &&
                (!requireAltGr ||
                    events.some(
                        (e) => e.type === "keydown" && (e.altGraph || e.code === "AltRight" || (e.ctrlKey && e.altKey))
                    ))
        });
    }

    steps.push(
        {
            id: "line-comment",
            prompt: "Toggle the line comment with " + chord("Ctrl+/", "Ctrl+:") + ".",
            seed: "return 2;",
            expected: "The line starts with //.",
            matches: (s) => s.text === "// return 2;"
        },
        {
            id: "quick-fix",
            prompt: "Invoke the sample quick fix with " + chord("Ctrl+.", "Ctrl+;") + ".",
            seed: "return 2;",
            expected: "The sample's quick-fix command runs.",
            matches: (s) => s.quickFix
        },
        {
            id: "indent",
            prompt: "Indent the line with " + chord("Ctrl+]", "Ctrl+^") + ".",
            seed: "return 2;",
            expected: "Two spaces precede return.",
            matches: (s) => s.text === "  return 2;"
        },
        {
            id: "outdent",
            prompt: "Outdent the line with " + chord("Ctrl+[", "Ctrl+)") + ".",
            seed: "  return 2;",
            expected: "The leading spaces are removed.",
            matches: (s) => s.text === "return 2;"
        },
        {
            id: "fold",
            prompt: "Fold the function with " + chord("Ctrl+Shift+[", "Ctrl+Shift+)") + ".",
            seed: block,
            expected: "The body collapses.",
            matches: (s) => s.folded
        },
        {
            id: "unfold",
            prompt: "Expand the function with " + chord("Ctrl+Shift+]", "Ctrl+Shift+^") + ".",
            seed: block,
            folded: true,
            expected: "The return statement is visible.",
            matches: (s) => !s.folded
        },
        {
            id: "bracket",
            prompt: "Jump to the closing bracket with " + chord("Ctrl+Shift+\\", "Ctrl+Shift+*") + ".",
            seed: "(price)",
            expected: "The caret lands before the closing parenthesis.",
            matches: (s) => s.anchor === 6 && s.head === 6
        }
    );

    typing("accent-vowel", `Press ${accent}, then a.`, dead ? "â" : "^a");
    typing("accent-space", `Press ${accent}, then Space.`, dead ? "^" : "^ ");
    typing("accent-consonant", `Press ${accent}, then b.`, "^b");
    for (const key of ["Backspace", "Escape", "ArrowLeft"]) {
        steps.push({
            id: "accent-" + key,
            seed: "ab",
            selection: [1, 1],
            plain: "compare",
            prompt: `In the plain field, press ${accent}, then ${key}, then x. Repeat in the editor.`,
            expected: "The editor and plain field finish with the same text and caret.",
            matches: (s, events) =>
                s.text.includes("x") &&
                s.text === s.plain &&
                s.anchor === s.plainAnchor &&
                s.head === s.plainHead &&
                (["plain", "editor"] as const).every((target) =>
                    events.some((e) => e.target === target && e.type === "keydown" && e.code === key)
                )
        });
    }
    steps.push({
        id: "accent-undo",
        prompt: `Press ${accent}, then a. Undo once with Ctrl+Z.`,
        expected: "One Undo restores an empty line.",
        matches: (s, events) =>
            s.text === "" &&
            s.head === 0 &&
            events.some((e) => e.type === "input") &&
            events.some((e) => e.type === "keydown" && e.ctrlKey && e.key?.toLowerCase() === "z")
    });

    if (international) {
        typing("acute-vowel", "Press apostrophe, then e.", "é");
        typing("diaeresis-vowel", "Press double quote, then u.", "ü");
    }
    for (const mark of ["'", '"']) {
        typing(
            "quote-" + (mark === "'" ? "single" : "double"),
            "Type " + (mark === "'" ? "an apostrophe" : "a double quote") + (international ? ", then Space." : "."),
            mark.repeat(2),
            1
        );
    }
    // AZERTY produces each of these via AltGr. The US layouts exercise their ordinary punctuation and pair rules.
    for (const char of french ? "@#{[|\\]}~€" : "@#{[|\\]}~") {
        const close = char === "{" ? "}" : char === "[" ? "]" : "";
        typing(
            "symbol-" + char.codePointAt(0),
            `Type ${char}${french ? " using AltGr" : ""}${char === "~" && dead ? ", then Space if the accent is pending" : ""}.`,
            char + close,
            1,
            french
        );
    }
    steps.push({
        id: "clipboard",
        seed: clipboard,
        selection: [0, clipboard.length],
        plain: "clipboard",
        prompt: "Copy the selected lines. Paste in the plain field, select all there and copy. In the editor press Ctrl+End and paste.",
        expected: "Both copies in the editor retain CRLF. The plain field contains two lines.",
        matches: (s, events) =>
            s.text === clipboard.repeat(2) &&
            s.plain === "one\ntwo" &&
            (["plain", "editor"] as const).every((target) =>
                ["copy", "paste"].every((type) => events.some((e) => e.target === target && e.type === type))
            )
    });
    return steps;
}
