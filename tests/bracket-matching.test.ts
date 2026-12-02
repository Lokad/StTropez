import { resolveLanguageConfiguration } from "../src/core/language-configuration.ts";
import { bufferReads } from "./buffer-reads.ts";
import assert from "node:assert/strict";
import { nextSeed } from "./fixtures/workloads.ts";
import test from "node:test";
import { TextBuffer } from "../src/index.ts";
import { bracketCursor, bracketNavigation, type BracketMatchCursor } from "../src/core/bracket-matching.ts";
import type { BracketMatchOptions, EditingRules, PairingContext } from "../src/index.ts";

function checkedCursor(
    configuration: ReturnType<typeof resolveLanguageConfiguration>,
    buffer: TextBuffer,
    caret: number,
    options?: BracketMatchOptions
): BracketMatchCursor {
    const beforeConstruction = bufferReads(buffer),
        cursor = bracketCursor(configuration, buffer, caret, options);
    const checkReads = (before: ReturnType<typeof bufferReads>, readUnits: number) => {
        const current = bufferReads(buffer);
        assert.equal(current.textExports, before.textExports);
        assert.equal(current.sliceUnits - before.sliceUnits, readUnits, "Unreported bracket-matching slice reads.");
    };
    const initial = cursor.snapshot();
    checkReads(beforeConstruction, initial.readUnits);
    assert.equal(initial.workUnits, 0);
    assert.equal(initial.readUnits, 0);
    return {
        snapshot: () => cursor.snapshot(),
        next: (budget = 4096) => {
            // These callbacks do not read source; oracle reads and other cursors stay outside this call.
            const before = bufferReads(buffer),
                prior = cursor.snapshot();
            try {
                return cursor.next(budget);
            } finally {
                const step = cursor.snapshot(),
                    work = step.workUnits - prior.workUnits,
                    reads = step.readUnits - prior.readUnits;
                checkReads(before, reads);
                if (Number.isSafeInteger(budget) && budget >= 256) assert.ok(work <= budget + 63);
                assert.ok(reads <= work + 256);
            }
        },
        dispose: () => {
            const before = bufferReads(buffer);
            try {
                cursor.dispose();
            } finally {
                assert.deepEqual(bufferReads(buffer), before);
            }
        }
    };
}

function finish(cursor: BracketMatchCursor, budget = 256) {
    try {
        for (;;) {
            const step = cursor.next(budget);
            assert.ok(Object.isFrozen(step));
            if (step.status === "ready") {
                assert.ok(Object.isFrozen(step.result));
                return step;
            }
            assert.equal(step.status, "running");
            assert.equal(step.result, null);
        }
    } finally {
        cursor.dispose();
    }
}
const match = (text: string, caret: number, configuration?: EditingRules, options?: BracketMatchOptions) =>
    finish(checkedCursor(resolveLanguageConfiguration(configuration), TextBuffer.from(text), caret, options)).result!;

test("matching follows known nested pairs in both directions and uses absolute UTF-16 offsets", () => {
    const matcher = resolveLanguageConfiguration(),
        pairs = [
            ["(", ")"],
            ["[", "]"],
            ["{", "}"]
        ] as const;
    let seed = 417;
    const random = () => {
        seed = nextSeed(seed);
        return seed;
    };
    for (let sample = 0; sample < 64; sample++) {
        let text = "😀\r\n",
            expected = new Map<number, number>();
        const add = (depth: number) => {
            const pair = pairs[random() % pairs.length]!,
                start = text.length;
            text += pair[0] + "x😀";
            if (depth < 3) for (let count = random() % 3; count > 0; count--) add(depth + 1);
            const end = text.length;
            text += pair[1];
            expected.set(start, end);
            expected.set(end, start);
        };
        add(0);
        add(0);
        text += "\n";
        // Fragmented storage has the same absolute coordinate contract.
        let buffer = TextBuffer.from(text.slice(0, 3));
        buffer = buffer.apply([{ from: 3, to: 3, insert: text.slice(3) }]).buffer;
        for (let caret = 0; caret <= text.length; caret++) {
            const at = expected.has(caret) ? caret : expected.has(caret - 1) ? caret - 1 : null;
            const result = finish(checkedCursor(matcher, buffer, caret)).result!;
            assert.equal(result.kind, at === null ? "none" : "matched");
            assert.equal(result.at, at);
            assert.equal(result.match, at === null ? null : expected.get(at));
            if (at !== null) assert.equal(result.direction, expected.get(at)! > at ? 1 : -1);
        }
    }
});

test("crossed nesting and EOF are unmatched; symmetric insertion pairs do not become bracket matches", () => {
    for (const text of ["([)]", "{)", "(", "(abc["]) assert.equal(match(text, 0).kind, "unmatched", text);
    for (const text of ["([)]", "(}", ")", "abc)"]) assert.equal(match(text, text.length).kind, "unmatched", text);
    assert.equal(match("", 0).kind, "none");
    assert.equal(match("hello", 2).kind, "none");
    const quotes = {
        pairs: [
            { open: '"', close: '"' },
            { open: "(", close: ")" }
        ]
    };
    assert.equal(match('"text"', 0, quotes).kind, "none");
    assert.equal(match('"()"', 1, quotes).kind, "matched");
    assert.equal(match("()", 0, { pairs: [] }).kind, "none");
    assert.equal(match("()[]", 2).match, 3); // At-caret bracket takes precedence over the previous one.
});

test("interior navigation skips balanced neighbors and shares eligibility, depth and work limits across both scans", () => {
    const jump = (text: string, caret: number, options?: BracketMatchOptions, language?: EditingRules) =>
        bracketNavigation(resolveLanguageConfiguration(language), TextBuffer.from(text), options, 1)(caret);
    const nested = "({[]} left 😀 right [()])";
    assert.equal(jump(nested, nested.indexOf("😀")), nested.length - 1);
    assert.equal(jump("outer(inner(value))", 14), 17);
    assert.equal(jump("<ignore> text", 11), undefined);
    assert.equal(jump("([]) text", 7), undefined);
    const skipped = jump("() [ignored] {}", 3, undefined, { allowPair: ({ pair }) => pair.open !== "[" });
    assert.equal(skipped, 13);
    assert.equal(jump("([)] text", 7), undefined);
    assert.equal(jump("( left ]", 4), undefined);
    assert.equal(jump("( left [ x ] right )", 9, undefined, { allowPair: ({ pair }) => pair.open !== "[" }), 19);
    assert.equal(jump("( [] left )", 7, { maxDepth: 1 }), undefined);
    assert.equal(jump("( left [] )", 3, { maxDepth: 1 }), undefined);
    const limited = jump("(" + "x".repeat(1200) + ")", 600, { maxWorkUnits: 1000 });
    assert.equal(limited, undefined);
});

test("multi-caret bracket jumps agree with individual scans on incomplete text and at search limits", () => {
    const cases = ["(" + "a".repeat(900) + ")", " ".repeat(700) + "([])", "(".repeat(301) + "]".repeat(301)];
    const shared = { open: "<", close: ">" };
    const configurations = [
        resolveLanguageConfiguration(),
        resolveLanguageConfiguration({ pairs: [shared, { open: "a", close: ">" }] }),
        resolveLanguageConfiguration({ pairs: [shared, { open: ">", close: "?" }] }),
        resolveLanguageConfiguration({
            pairs: [shared, { open: "a", close: ">" }, { open: ">", close: "?" }],
            allowPair: ({ from, pair, operation }) => (from + pair.open.charCodeAt(0) + operation.length) % 3 !== 0
        })
    ];
    for (const configuration of configurations)
        for (const text of cases) {
            const mid = text.length >> 1;
            const buffer = TextBuffer.from(text.slice(0, mid)).replace(mid, mid, text.slice(mid));
            for (const options of [{}, { maxDepth: 1 }, { maxWorkUnits: 260 }, { maxDepth: 2, maxWorkUnits: 700 }]) {
                const scan = bracketNavigation(configuration, buffer, options, 1);
                const indexed = bracketNavigation(configuration, buffer, options, text.length + 1);
                for (let caret = 0; caret <= text.length; caret++) {
                    assert.equal(indexed(caret), scan(caret), JSON.stringify({ text, caret, options }));
                }
            }
        }
});

test("host veto examines each existing delimiter with its direction, exact immutable buffer and range", () => {
    const buffer = TextBuffer.from('( "[)]" x )'),
        calls: PairingContext[] = [];
    const matcher = resolveLanguageConfiguration({
        allowPair: (context) => {
            calls.push(context);
            return context.from < 2 || context.from > 6;
        }
    });
    const result = finish(checkedCursor(matcher, buffer, 0));
    assert.equal(result.result!.match, buffer.length - 1);
    assert.equal(result.callbackCalls, calls.length);
    assert.ok(calls.some((call) => call.from === 4 && call.operation === "close"));
    for (const call of calls) {
        assert.equal(call.buffer, buffer);
        assert.equal(call.to, call.from + 1);
        assert.ok(Object.isFrozen(call));
        assert.equal(buffer.slice(call.from, call.to), call.operation === "open" ? call.pair.open : call.pair.close);
    }
    assert.equal(match("()", 0, { allowPair: () => false }).kind, "vetoed");
    assert.equal(match("()[]", 2, { allowPair: ({ pair }) => pair.open !== "[" }).at, 1);
});

test("shared closing delimiters retain possible openings and eligible dual-role characters are explicit", () => {
    const shared = {
        pairs: [
            { open: "a", close: ">" },
            { open: "b", close: ">" }
        ]
    };
    for (const [text, caret, other] of [
        ["ab>>", 0, 3],
        ["ab>>", 3, 0],
        ["ab>>", 2, 1],
        ["ba>>", 3, 0]
    ] as const)
        assert.equal(match(text, caret, shared).match, other);
    const dual = {
        pairs: [
            { open: "a", close: "b" },
            { open: "b", close: "c" }
        ]
    };
    assert.equal(match("abc", 1, dual).kind, "ambiguous");
    assert.equal(match("abc", 0, dual).kind, "ambiguous");
    assert.equal(match("ab", 0, { ...dual, allowPair: ({ pair }) => pair.open === "a" }).match, 1);
});

test("work, depth and cooperative budgets stay explicit without whole-buffer reads", () => {
    const buffer = TextBuffer.from("(" + "x".repeat(16_384) + ")"),
        matcher = resolveLanguageConfiguration();
    const cursor = checkedCursor(matcher, buffer, 0, { maxWorkUnits: 2048 }),
        first = cursor.next(256);
    assert.equal(first.status, "running");
    assert.equal(first.result, null);
    assert.equal(first.workUnits, 256);
    const final = finish(cursor);
    assert.equal(final.result!.kind, "limited");
    assert.equal(final.result!.limit, "work");
    assert.equal(final.workUnits, 2048);
    assert.ok(final.readUnits <= final.workUnits + 256);
    assert.equal(match("((x))", 0, undefined, { maxDepth: 1 }).limit, "depth");
    assert.equal(match("((x))", 0, undefined, { maxDepth: 2 }).kind, "matched");
    assert.equal(match("()", 0, undefined, { maxWorkUnits: 4 }).kind, "matched");
    assert.equal(match("()", 0, undefined, { maxWorkUnits: 3 }).limit, "work");
    // A large shared-closing configuration cannot hide its callback loop within one scan unit.
    let calls = 0;
    const many = resolveLanguageConfiguration({
        pairs: Array.from({ length: 1500 }, (_, i) => ({ open: String.fromCharCode(1000 + i), close: ">" })),
        allowPair: () => {
            calls++;
            return true;
        }
    });
    const dense = checkedCursor(many, TextBuffer.from(">"), 0, { maxWorkUnits: 600 });
    assert.equal(dense.next(256).status, "running");
    assert.ok(calls <= 256);
    assert.equal(finish(dense).result!.limit, "work");
    assert.ok(calls <= 600);
});

test("configuration and cursor captures survive caller mutation and disposal; callback failures propagate", () => {
    const pairs = [{ open: "(", close: ")" }],
        matcher = resolveLanguageConfiguration({ pairs }),
        before = TextBuffer.from("(x)");
    pairs[0]!.close = "]";
    pairs.push({ open: "[", close: "]" });
    const cursor = checkedCursor(matcher, before, 0),
        edited = before.apply([{ from: 2, to: 3, insert: "]" }]).buffer;
    assert.equal(finish(cursor).result!.match, 2);
    assert.equal(finish(checkedCursor(matcher, edited, 0)).result!.kind, "unmatched");
    assert.equal(cursor.snapshot().status, "disposed");
    assert.equal(cursor.next().result, null);
    const throwing = checkedCursor(
        resolveLanguageConfiguration({
            allowPair: () => {
                throw new Error("host failure");
            }
        }),
        before,
        0
    );
    assert.throws(() => throwing.next(), /host failure/);
    assert.equal(throwing.snapshot().status, "failed");
    assert.equal(throwing.snapshot().failure, "host failure");
    throwing.dispose();
    assert.ok(Object.isFrozen(matcher));
    assert.ok(Object.isFrozen(matcher.pairs[0]));
});

test("invalid caret, limits, work budgets and pair configurations are refused", () => {
    const matcher = resolveLanguageConfiguration(),
        buffer = TextBuffer.from("()");
    for (const at of [-1, 3, 0.5, NaN, Infinity]) assert.throws(() => bracketCursor(matcher, buffer, at), RangeError);
    for (const value of [0, -1, 0.5, NaN, Infinity])
        for (const key of ["maxWorkUnits", "maxDepth"])
            assert.throws(() => bracketCursor(matcher, buffer, 0, { [key]: value }), RangeError);
    const cursor = checkedCursor(matcher, buffer, 0);
    assert.throws(() => cursor.next(255), RangeError);
    cursor.dispose();
    assert.throws(() => resolveLanguageConfiguration({ pairs: [{ open: "\n", close: ")" }] }), RangeError);
});
