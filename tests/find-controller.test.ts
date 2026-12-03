import test from "node:test";
import { nextSeed } from "./fixtures/workloads.ts";
import assert from "node:assert/strict";
import { TextBuffer, Workspace } from "../src/index.ts";
import { LiteralSearch } from "../src/core/search.ts";
import { unchangedPositionEdges } from "../src/core/positions.ts";
import { FindIndex } from "../src/core/find-index.ts";
import { LiteralFindRepair } from "../src/browser/find-index.ts";
import { findController, findPane } from "./helpers/find-editor.ts";
import type { FindBackend, FindQueryCapture, FindPlanStep } from "../src/core/find.ts";
import type { SearchStep } from "../src/core/search.ts";
import type { FindSnapshot } from "../src/browser/index.ts";
import { regexMatches, regexReplacement } from "../src/core/regex-search.ts";
import { compareText } from "../src/core/comparison.ts";

const options = { matchCase: true, wholeWord: false };
function scan(buffer: TextBuffer, query: string, settings = options) {
    const cursor = new LiteralSearch(buffer, query, { ...settings, lineEndings: "equivalent" }),
        index = new FindIndex();
    let reads = 0;
    for (;;) {
        const step = cursor.next();
        reads += step.readUnits;
        step.matches.forEach((m) => index.append(m));
        if (step.done) break;
    }
    cursor.dispose();
    return { index, reads };
}
function finish(repair: LiteralFindRepair, units = 4096, matches = 64) {
    let reads = 0;
    for (let turns = 0; ; turns++) {
        assert.ok(turns < 100000);
        const step = repair.next(units, matches);
        reads += step.readUnits;
        if (step.done) break;
    }
    repair.dispose();
    return reads;
}
const all = (index: FindIndex) => Array.from({ length: index.count }, (_, i) => index.at(i));

test("find index slices keep captured pages immutable through shifts, appends and repeated joins", () => {
    const original = new FindIndex();
    for (let i = 0; i < 5000; i++) original.append({ from: i * 4, to: i * 4 + 2 });
    const captured = all(original),
        ranges = original.matchesIn(0, 800);
    let index = original;
    for (let turn = 0; turn < 40; turn++) {
        const next = new FindIndex();
        next.appendRange(index, 0, 2049);
        next.appendRange(index, 2049, index.count, 1);
        next.append({ from: 30000 + turn * 4, to: 30002 + turn * 4 });
        index = next;
    }
    original.append({ from: 40000, to: 40002 });
    assert.deepEqual(all(original).slice(0, 5000), captured);
    assert.equal(index.count, 5040);
    assert.deepEqual(index.at(2048), captured[2048]);
    assert.deepEqual(index.at(2049), { from: 8236, to: 8238 });
    assert.equal(index.lowerBound(8236), 2049);
    assert.equal(index.lowerBound(8237), 2050);
    assert.equal(index.at(5039).from, 30156);
    assert.deepEqual(ranges, captured.slice(0, 200));
    assert.ok(Object.isFrozen(ranges) && ranges.every(Object.isFrozen));
    assert.throws(() => index.at(index.count), RangeError);
});

test("range queries include crossing matches and UTF-16 point boundaries across shared pages", () => {
    const index = new FindIndex(),
        expected: { from: number; to: number }[] = [];
    for (let i = 0; i < 5000; i++) {
        const from = i * 5;
        for (const match of [
            { from, to: from },
            { from, to: from + 4 }
        ]) {
            expected.push(match);
            index.append(match);
        }
    }
    const shifted = new FindIndex();
    shifted.appendRange(index, 0, index.count, 3);
    const values = expected.map((m) => ({ from: m.from + 3, to: m.to + 3 }));
    for (let from = 0; from <= 25004; from += 7)
        for (const width of [0, 1, 13]) {
            const to = from + width;
            assert.deepEqual(
                shifted.matchesIn(from, to),
                values.filter((m) =>
                    m.from === m.to
                        ? m.from >= from && (from === to ? m.from === to : m.from < to)
                        : from < to && m.from < to && m.to > from
                )
            );
        }
    const unicode = scan(TextBuffer.from("a𐐀𐐨z"), "𐐀", { matchCase: false, wholeWord: false }).index;
    assert.deepEqual(unicode.matchesIn(2, 4), [
        { from: 1, to: 3 },
        { from: 3, to: 5 }
    ]);
    assert.deepEqual(unicode.matchesIn(3, 3), []);
    for (const [from, to] of [
        [-1, 0],
        [2, 1],
        [0, Infinity],
        [0.5, 1]
    ])
        assert.throws(() => index.matchesIn(from!, to!), RangeError);
});

test("local literal repair reuses a large suffix but repeated-pattern phase changes scan to the end", (t) => {
    const text = "const sample = 1;\n".repeat(20000),
        before = TextBuffer.from(text),
        base = scan(before, "sample"),
        from = text.length / 2 + 6;
    const buffer = before.replace(from, from + 6, "other"),
        repair = new LiteralFindRepair(buffer, "sample", options, base.index, before.length, {
            prefix: from,
            suffix: before.length - from - 6
        });
    const retainedPrefixMatches = repair.index.count;
    assert.ok(retainedPrefixMatches > 9000);
    const reads = finish(repair);
    assert.deepEqual(all(repair.index), all(scan(buffer, "sample").index));
    assert.ok(reads < 4096);
    assert.ok(base.reads >= before.length);
    const repeated = TextBuffer.from("a".repeat(20000)),
        old = scan(repeated, "aa").index,
        changed = repeated.replace(10000, 10000, "a");
    const parity = new LiteralFindRepair(changed, "aa", options, old, repeated.length, {
        prefix: 10000,
        suffix: 10000
    });
    const fallbackReads = finish(parity);
    assert.ok(fallbackReads >= 10000);
    assert.deepEqual(all(parity.index), all(scan(changed, "aa").index));
    t.diagnostic(
        JSON.stringify({
            sourceUnits: before.length,
            fullReadUnits: base.reads,
            repairReadUnits: reads,
            retainedPrefixMatches,
            repeatedFallbackReadUnits: fallbackReads
        })
    );
});

test("literal repair agrees with fresh search across batches, raw surrogate seams, case and word boundaries", () => {
    let seed = 0x51a710;
    const random = (n: number) => {
        seed = nextSeed(seed);
        return (seed >>> 8) % n;
    };
    const alphabet = ["a", "b", " ", "K", "k", "𐐀", "𐐨", "\ud801", "\udc00", "\n", "\u0301", "\u200c", "_", "\r"];
    const text = (n: number) => Array.from({ length: n }, () => alphabet[random(alphabet.length)]!).join("");
    const workspace = new Workspace(),
        documentId = workspace.createTextResource({
            title: "Source",
            key: { scope: "find", resource: "differential", variant: "working" },
            text: ""
        }).documentId;
    for (let trial = 0; trial < 2000; trial++) {
        const original = text(20 + random(100));
        workspace.edit({
            documentId,
            expectedRevision: workspace.document(documentId).revision,
            origin: "human",
            edits: [{ from: 0, to: workspace.document(documentId).buffer.length, insert: original }]
        });
        const before = workspace.document(documentId),
            query =
                trial % 3
                    ? text(1 + random(4))
                    : original.slice(random(original.length - 3), original.length).slice(0, 3);
        const settings = { wholeWord: !!(trial & 1), matchCase: !!(trial & 2) },
            old = scan(before.buffer, query, settings).index;
        const a = random(Math.floor(original.length / 2)),
            b = a + random(Math.floor(original.length / 2) - a + 1);
        const c = Math.floor(original.length / 2) + 1 + random(original.length - Math.floor(original.length / 2)),
            d = c + random(original.length - c + 1);
        workspace.edit({
            documentId,
            expectedRevision: before.revision,
            origin: "human",
            edits: [
                { from: a, to: b, insert: text(random(8)) },
                { from: c, to: d, insert: text(random(8)) }
            ]
        });
        const current = workspace.document(documentId);
        if (current.revision === before.revision) continue;
        const proof = unchangedPositionEdges(current.change!.mapping)!;
        const repair = new LiteralFindRepair(current.buffer, query, settings, old, before.buffer.length, proof);
        finish(repair, 1 + random(19), 1 + random(4));
        assert.deepEqual(all(repair.index), all(scan(current.buffer, query, settings).index), `batch ${trial}`);
        workspace.undo({ documentId, expectedRevision: current.revision });
        const undone = workspace.document(documentId),
            inverse = new LiteralFindRepair(
                undone.buffer,
                query,
                settings,
                repair.index,
                current.buffer.length,
                unchangedPositionEdges(undone.change!.mapping)!
            );
        finish(inverse, 1 + random(19), 1 + random(4));
        assert.deepEqual(all(inverse.index), all(old), `undo ${trial}`);
    }
});

test("caseless repair cannot expose a clipped surrogate as a new literal match", () => {
    const before = TextBuffer.from("xx𐐀xxxx"),
        buffer = before.replace(7, 7, "!"),
        settings = { matchCase: false, wholeWord: false };
    const repair = new LiteralFindRepair(
        buffer,
        "\udc00",
        settings,
        scan(before, "\udc00", settings).index,
        before.length,
        { prefix: 7, suffix: 1 }
    );
    finish(repair, 1, 1);
    assert.deepEqual(all(repair.index), all(scan(buffer, "\udc00", settings).index));
});

function fixture(text: string, clock: Pick<Performance, "now"> = performance) {
    const errors: unknown[] = [],
        workspace = new Workspace({ onListenerError: (error) => errors.push(error) });
    const documentId = workspace.createTextResource({
        title: "Source",
        key: { scope: "find", resource: "retention", variant: "working" },
        text
    }).documentId;
    const view = workspace.createDocumentView(documentId);
    const { editor, tasks, step, drain: runTasks } = findPane(view, { now: () => clock.now() });
    const find = findController(workspace, editor),
        document = () => workspace.document(documentId);
    const drain = () => {
        runTasks();
        assert.deepEqual(errors, []);
    };
    const edit = (from: number, to: number, insert: string) => {
        assert.equal(
            workspace.edit({
                documentId,
                expectedRevision: document().revision,
                origin: "human",
                edits: [{ from, to, insert }],
                kind: "replace"
            }).status,
            "done"
        );
    };
    const select = (anchor: number, head = anchor) =>
        view.setSelection({ expectedRevision: document().revision, selection: { anchor, head } });
    const dispose = () => {
        find.dispose();
        view.dispose();
        assert.equal(tasks.size, 0);
        assert.equal(workspace.metrics().leases, 0);
        assert.equal(workspace.metrics().subscriptions, 0);
    };
    return { workspace, documentId, view, find, document, tasks, step, drain, edit, select, dispose };
}

test("Replace reveals an unseen match first and Undo restores a previewed match as the selection", () => {
    const f = fixture("before\na cat\nafter");
    try {
        const original = f.document();
        f.find.setQuery("cat");
        f.drain();
        assert.ok(f.find.replaceCurrent("dog"));
        assert.equal(f.document(), original);
        assert.equal(f.view.getSnapshot().selection.anchor, 9);
        assert.equal(f.view.getSnapshot().selection.head, 12);
        assert.ok(f.find.replaceCurrent("dog"));
        f.drain();
        assert.equal(f.document().text(), "before\na dog\nafter");

        f.select(0);
        f.find.setQuery("dog", { preview: true });
        f.drain();
        assert.equal(f.view.getSnapshot().selection.head, 0);
        assert.ok(f.find.replaceCurrent("mouse"));
        f.drain();
        assert.ok(
            f.workspace.undo({ documentId: f.documentId, expectedRevision: f.document().revision }).status === "done"
        );
        const { anchor, head } = f.view.getSnapshot().selection;
        assert.equal(f.document().buffer.slice(anchor, head), "dog");
    } finally {
        f.dispose();
    }
});

test("multiline Find repairs mixed endings and replaces a manually selected overlap in its original coordinates", () => {
    const f = fixture("a\r\na\r\na\r\na");
    try {
        f.find.setQuery("a\na");
        f.drain();
        assert.equal(f.find.getSnapshot().count, 2);
        f.select(3, 7);
        assert.equal(f.find.replaceCurrent("b").status, "done");
        f.drain();
        assert.equal(f.document().text(), "a\r\nb\r\na");
        assert.equal(f.find.getSnapshot().count, 0);
        f.edit(3, 4, "a");
        f.drain();
        assert.deepEqual(f.find.matchesIn(0, f.document().buffer.length), [{ from: 0, to: 4 }]);
        f.edit(1, 2, "");
        f.drain();
        assert.deepEqual(f.find.matchesIn(0, f.document().buffer.length), [{ from: 0, to: 3 }]);
    } finally {
        f.dispose();
    }
});

test("preview keeps the selection, replacement advances, and edits cancel a pending preview", () => {
    const f = fixture("a cat, a cat, a cat");
    try {
        f.select(8);
        const selected = f.view.getSnapshot().selectionSet;
        f.find.setQuery("cat", { preview: true });
        f.drain();
        assert.equal(f.find.getSnapshot().current, 1);
        assert.equal(f.view.getSnapshot().selectionSet, selected);
        f.find.setFlags({ wholeWord: true });
        f.drain();
        assert.equal(f.find.getSnapshot().current, 1);
        assert.equal(f.view.getSnapshot().selectionSet, selected);
        assert.equal(f.find.replaceCurrent("dog").status, "done");
        f.drain();
        assert.equal(f.document().text(), "a cat, a dog, a cat");
        assert.equal(f.find.getSnapshot().current, 1);
        assert.equal(f.find.getSnapshot().wrappedTo, null);
        assert.equal(f.find.next().status, "done");
        assert.equal(f.find.getSnapshot().wrappedTo, "start");
        assert.equal(f.find.next(-1).status, "done");
        assert.equal(f.find.getSnapshot().wrappedTo, "end");
        f.find.setQuery("dog", { preview: true });
        f.edit(0, 0, "a ");
        f.drain();
        assert.equal(f.find.getSnapshot().count, 1);
        assert.equal(f.find.getSnapshot().current, null);
        f.find.setQuery("cat", { preview: true });
        f.select(0);
        f.drain();
        assert.equal(f.find.getSnapshot().current, null);
        assert.equal(f.find.getSnapshot().wrappedTo, null);
        assert.notEqual(f.find.acceptPreview().status, "done");
        f.find.setQuery("dog", { preview: true });
        f.drain();
        f.select(1);
        assert.deepEqual(
            f.find.acceptPreview(),
            { status: "refused", reason: "no-preview" },
            "dismissing an old preview preserves a newer selection"
        );
        f.find.setQuery("dog", { preview: true });
        assert.deepEqual(
            f.find.acceptPreview(),
            { status: "refused", reason: "no-preview" },
            "closing before discovery cannot schedule a later selection"
        );
        f.drain();
        assert.equal(f.find.acceptPreview().status, "done");
        assert.notEqual(f.find.acceptPreview().status, "done");
        const { anchor, head } = f.view.getSnapshot().selection;
        assert.equal(f.document().buffer.slice(anchor, head), "dog");
    } finally {
        f.dispose();
    }
});

test("refining a query follows the last Find selection at the same start", () => {
    const f = fixture("quantities, quantity, quantity");
    const query = (value: string) => f.find.setQuery(value, { preview: true });
    const range = () => [f.view.getSnapshot().selection.anchor, f.view.getSnapshot().selection.head];
    try {
        f.select(0);
        query("quan");
        f.drain();
        assert.equal(f.find.getSnapshot().current, 0);
        f.find.next();
        assert.deepEqual(range(), [12, 16]);
        query("quant");
        query("quanti");
        query("quantity");
        f.drain();
        assert.deepEqual(range(), [12, 20]);
        assert.equal(f.find.getSnapshot().current, 0);
        assert.equal(f.find.next().status, "done");
        assert.deepEqual(range(), [22, 30]);
        query("quan");
        f.drain();
        assert.deepEqual(range(), [22, 26]);
        query("quantities");
        f.drain();
        assert.deepEqual(range(), [22, 26]);
        assert.equal(f.find.getSnapshot().current, 0);
        assert.equal(f.find.acceptPreview().status, "done");
        assert.deepEqual(range(), [0, 10]);
        query("quan");
        f.select(12, 16);
        f.drain();
        assert.deepEqual(range(), [12, 16]);
        assert.equal(f.find.getSnapshot().current, 1);
        assert.notEqual(f.find.acceptPreview().status, "done");
        f.select(13);
        assert.equal(f.find.getSnapshot().current, 1);
        f.select(11);
        assert.equal(f.find.getSnapshot().current, null);
        f.select(12, 16);
        query("quantity");
        f.drain();
        assert.deepEqual(range(), [12, 16]);
    } finally {
        f.dispose();
    }
});

test("initial literal Next and Previous select during the command, including a preview and wrap", () => {
    const f = fixture("cat\ndog\ncat");
    const navigate = (direction: 1 | -1) => f.find.next(direction, { whenReady: true });
    try {
        f.find.setQuery("cat", { preview: true });
        assert.equal(f.find.getSnapshot().status, "searching");
        assert.deepEqual(navigate(1), { status: "done", value: "selected" });
        assert.partialDeepStrictEqual(f.view.getSnapshot().selection, { anchor: 0, head: 3 });
        assert.deepEqual(navigate(1), { status: "done", value: "selected" });
        assert.partialDeepStrictEqual(f.view.getSnapshot().selection, { anchor: 8, head: 11 });

        f.select(0);
        f.find.setQuery("cat");
        assert.deepEqual(navigate(-1), { status: "done", value: "selected" });
        assert.partialDeepStrictEqual(f.view.getSnapshot().selection, { anchor: 8, head: 11 });
        assert.equal(f.find.getSnapshot().wrappedTo, "end");
        f.select(4);
        f.drain();
        assert.partialDeepStrictEqual(f.view.getSnapshot().selection, { anchor: 4, head: 4 });

        const folds = f.view.folding;
        folds.setRanges(folds.getSnapshot(), [{ id: "block", from: 0, to: 8, collapsed: false }]);
        f.select(0);
        f.find.setQuery("dog", { preview: true });
        folds.setCollapsed(folds.getSnapshot(), ["block"], true);
        folds.setCollapsed(folds.getSnapshot(), ["block"], false);
        f.drain();
        assert.notEqual(f.find.acceptPreview().status, "done");
        f.select(0, 3);
        f.find.setQuery("cat");
        f.drain();
        assert.equal(f.find.replaceCurrent("kitten").status, "done");
        folds.setCollapsed(folds.getSnapshot(), ["block"], true);
        f.drain();
        assert.equal(f.view.getSnapshot().selection.head, 6, "folding preserves the caret after replacement");
    } finally {
        f.dispose();
    }
});

test("literal tasks bound advances and elapsed work, publish once and preserve repair and cancellation", () => {
    const original = LiteralSearch.prototype.next;
    for (const cost of [0, 1]) {
        let time = 0;
        const calls: { units: number; matches: number; read: number }[] = [];
        LiteralSearch.prototype.next = function (units = 32768, matches = 8192) {
            const result = original.call(this, units, matches);
            time += cost;
            calls.push({ units, matches, read: result.readUnits });
            return result;
        };
        const f = fixture("cat ".repeat(100000), { now: () => time });
        let publications = 0;
        const stop = f.find.subscribe(() => publications++);
        try {
            f.find.setFlags({ wholeWord: true });
            f.find.setQuery("cat");
            const before = publications;
            f.step();
            assert.equal(calls.length, cost ? 4 : 32);
            assert.ok(calls.every((call) => call.units === 4096 && call.matches === 1024 && call.read <= 4096));
            assert.equal(publications, before + 1);
            assert.equal(f.find.getSnapshot().status, "searching");
            assert.equal(f.tasks.size, 1);
            assert.equal(f.find.metrics().maxScanStepMs, cost);
            const obsolete = [...f.tasks.values()][0]!.run,
                advanced = calls.length;
            f.find.setQuery("dog");
            const replacement = [...f.tasks];
            obsolete();
            assert.deepEqual([...f.tasks], replacement);
            assert.equal(calls.length, advanced);
            assert.equal(f.find.getSnapshot().count, 0);
            f.find.setQuery("cat");
            f.drain();
            assert.equal(f.find.getSnapshot().count, 100000);
            calls.length = 0;
            f.edit(40000, 40003, "dog");
            assert.equal(f.find.getSnapshot().retained, true);
            f.step();
            assert.equal(calls[0]!.units, 4096);
            assert.equal(calls[0]!.matches, 64);
            f.drain();
            assert.equal(f.find.getSnapshot().count, 99999);
            assert.equal(f.find.getSnapshot().status, "ready");
        } finally {
            stop();
            f.dispose();
            LiteralSearch.prototype.next = original;
        }
    }
});

test("confirmed matches remain navigable and replaceable during repair without wrapping over unknown matches", () => {
    const f = fixture("cat ".repeat(20000));
    try {
        f.find.setQuery("cat");
        f.drain();
        const previous = f.find.matchesIn(0, f.document().buffer.length);
        f.edit(40000, 40003, "dog");
        const state = f.find.getSnapshot();
        assert.equal(state.status, "searching");
        assert.equal(state.retained, true);
        assert.ok(state.count > 9000);
        assert.deepEqual(
            f.find.matchesIn(0, 400),
            previous.filter((m) => m.from < 400)
        );
        f.select(0);
        assert.notEqual(f.find.next(-1).status, "done");
        assert.equal(f.find.next().status, "done");
        assert.equal(f.view.getSnapshot().selection.anchor, 0);
        assert.equal(f.view.getSnapshot().selection.head, 3);
        f.select(60000);
        assert.notEqual(f.find.next(-1).status, "done");
        assert.notEqual(f.find.next().status, "done");
        const revision = f.document().revision;
        f.find.replaceAll("wrong");
        assert.equal(f.document().revision, revision);
        f.select(4, 7);
        assert.deepEqual(f.find.replaceCurrent("kitten"), { status: "done", value: "replaced" });
        assert.equal(f.find.getSnapshot().retained, true);
        f.drain();
        assert.equal(f.find.getSnapshot().count, 19998);
        assert.equal(f.find.getSnapshot().status, "ready");
        assert.deepEqual(f.find.matchesIn(0, f.document().buffer.length), all(scan(f.document().buffer, "cat").index));
        f.workspace.undo({ documentId: f.documentId, expectedRevision: f.document().revision });
        f.drain();
        assert.equal(f.find.getSnapshot().count, 19999);
        f.workspace.undo({ documentId: f.documentId, expectedRevision: f.document().revision });
        f.drain();
        assert.equal(f.find.getSnapshot().count, 20000);
        f.workspace.redo({ documentId: f.documentId, expectedRevision: f.document().revision });
        f.drain();
        assert.equal(f.find.getSnapshot().count, 19999);
        f.edit(60000, 60003, "dog");
        f.select(4, 7);
        const history = f.workspace.observeHistory(f.documentId).getSnapshot();
        assert.equal(f.find.replaceCurrent("cat").status, "done");
        assert.equal(f.find.getSnapshot().status, "searching");
        assert.equal(f.find.getSnapshot().retained, true);
        f.drain();
        assert.equal(f.find.getSnapshot().status, "ready");
        assert.equal(f.find.getSnapshot().count, 19998);
        assert.equal(f.find.getSnapshot().reason, "replaced");
        assert.deepEqual(f.workspace.observeHistory(f.documentId).getSnapshot(), history);
    } finally {
        f.dispose();
    }
});

test("an edit inside a long row keeps later literal matches usable without navigating across unverified text", async () => {
    const source = "cat\r\npadding\r\ncat" + ".".repeat(6000) + "\r\ncat cat",
        f = fixture(source);
    try {
        f.find.setQuery("cat");
        f.drain();
        const edited = source.indexOf("cat", 3),
            replacement = "dog cat cat cat";
        f.edit(edited, edited + 3, replacement);
        await Promise.resolve(); // The bounded first advance cannot reach the next row.
        const last = f.document().buffer.length,
            suffix = last - 7;
        assert.equal(f.find.getSnapshot().status, "searching");
        assert.deepEqual(f.find.matchesIn(0, last), [
            { from: 0, to: 3 },
            { from: suffix, to: suffix + 3 },
            { from: last - 3, to: last }
        ]);
        f.select(edited, edited + 3);
        assert.notEqual(f.find.replaceCurrent("wrong").status, "done");
        f.find.replaceAll("wrong");
        assert.equal(f.document().buffer.slice(edited, edited + 3), "dog");
        f.select(3);
        assert.notEqual(f.find.next().status, "done");
        f.select(suffix);
        assert.notEqual(f.find.next(-1).status, "done");
        assert.equal(f.find.next().status, "done");
        assert.equal(f.find.getSnapshot().current, 1);
        f.drain();
        assert.equal(f.find.getSnapshot().count, 6);
        assert.equal(f.find.getSnapshot().current, 4);
        assert.equal(f.find.replaceCurrent("last").status, "done");
        f.drain();
        assert.equal(f.document().buffer.slice(suffix, f.document().buffer.length), "last cat");
    } finally {
        f.dispose();
    }
});

test("rapid edits accumulate safe bounds and undo to the completed capture reuses it immediately", () => {
    const f = fixture("K k cat\n".repeat(2000));
    try {
        f.find.setFlags({ matchCase: false, wholeWord: true });
        f.find.setQuery("k");
        f.drain();
        const original = f.document().buffer,
            ranges = f.find.matchesIn(0, f.document().buffer.length);
        f.edit(8000, 8001, "x");
        f.workspace.undo({ documentId: f.documentId, expectedRevision: f.document().revision });
        assert.equal(f.document().buffer, original);
        assert.equal(f.find.getSnapshot().status, "ready");
        assert.deepEqual(f.find.matchesIn(0, f.document().buffer.length), ranges);
        f.edit(12000, 12000, "long ");
        f.edit(2000, 2001, "k_");
        f.edit(14000, 14002, "K ");
        f.drain();
        const expected = scan(f.document().buffer, "k", { wholeWord: true, matchCase: false }).index;
        assert.equal(f.find.getSnapshot().count, expected.count);
        assert.deepEqual(f.find.matchesIn(0, f.document().buffer.length), all(expected));
        f.edit(10000, 10000, "k ");
        f.find.setQuery("cat");
        assert.equal(f.find.getSnapshot().retained, false);
        assert.equal(f.find.getSnapshot().count, 0);
        f.drain();
        assert.equal(
            f.find.getSnapshot().count,
            scan(f.document().buffer, "cat", { wholeWord: true, matchCase: false }).index.count
        );
        f.edit(10000, 10000, "cat ");
        f.find.setQuery("");
        f.edit(10000, 10000, "cat ");
        f.drain();
        assert.equal(f.find.getSnapshot().status, "idle");
        assert.equal(f.find.getSnapshot().count, 0);
    } finally {
        f.dispose();
    }
});

test("range captures reject old queries, revisions and disposed views while returned matches stay immutable", () => {
    const f = fixture("cat dog ".repeat(400));
    try {
        f.find.setQuery("cat");
        f.drain();
        const initial = f.find.getSnapshot(),
            captured = f.find.matchesIn(3192, 3200, initial);
        assert.deepEqual(captured, [{ from: 3192, to: 3195 }]);
        assert.ok(Object.isFrozen(captured) && captured.every(Object.isFrozen));
        f.find.setFlags({ matchCase: true });
        f.select(3192);
        f.find.next();
        assert.equal(f.find.getSnapshot().matchesVersion, initial.matchesVersion);
        assert.deepEqual(f.find.matchesIn(3192, 3200, initial), captured);
        f.find.setQuery("dog");
        f.drain();
        const changed = f.find.getSnapshot();
        assert.equal(changed.count, initial.count);
        assert.ok(changed.matchesVersion > initial.matchesVersion);
        assert.deepEqual(f.find.matchesIn(3192, 3200, initial), []);
        assert.deepEqual(f.find.matchesIn(3192, 3200, changed), [{ from: 3196, to: 3199 }]);
        f.edit(0, 8, "");
        assert.deepEqual(f.find.matchesIn(3192, 3200, changed), []);
        f.drain();
        assert.deepEqual(f.find.matchesIn(3184, 3192), [{ from: 3188, to: 3191 }]);
        assert.deepEqual(captured, [{ from: 3192, to: 3195 }]);
        assert.throws(() => f.find.matchesIn(0, 3200), RangeError);
        f.find.setQuery("");
        assert.deepEqual(f.find.matchesIn(0, 10), []);
        f.find.dispose();
        assert.deepEqual(f.find.matchesIn(0, 3200, initial), []);
    } finally {
        f.dispose();
    }
});

test("controller and workspace notifications reject writes and defer cancellation through nested delivery", async (t) => {
    const errors: unknown[] = [],
        workspace = new Workspace({ onListenerError: (error) => errors.push(error) });
    const documentId = workspace.createTextResource({
        title: "Source",
        key: { scope: "find", resource: "notifications", variant: "working" },
        text: "cat"
    }).documentId;
    const view = workspace.createDocumentView(documentId);
    const { editor, tasks } = findPane(view);
    const scope = workspace.createNotificationScope();
    const observe = t.mock.method(workspace, "createNotificationScope", () => scope);
    const find = findController(workspace, editor);
    observe.mock.restore();
    const comparison = compareText(workspace, documentId, { text: TextBuffer.from("cat"), version: "one" });
    const other = new Workspace(),
        independent = other.createTextResource({
            title: "Other",
            key: { scope: "find", resource: "other", variant: "working" },
            text: "a"
        }).documentId;
    const write = () =>
        workspace.edit({
            documentId,
            expectedRevision: workspace.document(documentId).revision,
            origin: "human",
            edits: [{ from: 0, to: 0, insert: "x" }]
        });
    const rejected: string[] = [],
        attempt = (name: string, command: () => unknown) => {
            try {
                command();
            } catch (error) {
                if (error instanceof Error && /Reentrant mutation/.test(error.message)) rejected.push(name);
                else errors.push(error);
            }
        };
    let attempted = false;
    const stops = [
        find.subscribe(() => {
            if (attempted) return;
            attempted = true;
            attempt("workspace", write);
            attempt("comparison", () => comparison.advance());
            attempt("find", () => find.dispose());
            other.edit({
                documentId: independent,
                expectedRevision: 0,
                origin: "human",
                edits: [{ from: 0, to: 1, insert: "b" }]
            });
        })
    ];
    try {
        find.setQuery("cat");
        assert.deepEqual(rejected, ["workspace", "comparison"]);
        assert.equal(workspace.document(documentId).revision, 0);
        assert.equal(other.document(independent).text(), "b");
        const seen: number[] = [];
        stops.push(
            workspace.subscribe(() => {
                seen.push(workspace.document(documentId).revision);
                attempt("after nested workspace", write);
                attempt("after nested find", () => find.dispose());
            })
        );
        write();
        assert.deepEqual(seen, [1]);
        assert.equal(find.getSnapshot().revision, 1);
        assert.deepEqual(rejected, ["workspace", "comparison", "after nested workspace"]);
        assert.equal(find.getSnapshot().status, "searching");
        assert.equal(workspace.document(documentId).text(), "xcat");
        await Promise.resolve();
        assert.equal(find.getSnapshot().status, "disposed");
        assert.equal(comparison.advance().status, "ready");
        assert.deepEqual(errors, []);
        find.dispose();
        assert.equal(scope.subscriptionCount(), 0);
        assert.throws(() => find.subscribe(() => {}), /Find controller is disposed/);
        assert.equal(scope.subscriptionCount(), 0);
    } finally {
        stops.forEach((stop) => stop());
        find.dispose();
        comparison.dispose();
        view.dispose();
        assert.equal(tasks.size, 0);
        assert.equal(workspace.metrics().subscriptions, 0);
        assert.equal(workspace.metrics().leases, 0);
    }
});

test("changing whole-word mode excludes selected substring matches", () => {
    const workspace = new Workspace(),
        original = "cat scatter cat_ cat",
        documentId = workspace.createTextResource({
            title: "Source",
            key: { scope: "find", resource: "options", variant: "working" },
            text: original
        }).documentId;
    const view = workspace.createDocumentView(documentId);
    let focused = 0;
    const { editor, tasks, drain } = findPane(view, {
        focus: () => {
            focused++;
        }
    });
    const find = findController(workspace, editor);
    try {
        view.setSelection({
            expectedRevision: 0,
            selection: { anchor: original.length, head: original.lastIndexOf("cat") }
        });
        const selected = view.getSnapshot().selectionSet;
        find.setQuery("cat");
        drain();
        assert.equal(find.getSnapshot().count, 4);
        assert.equal(find.getSnapshot().current, 3);
        const before = workspace.document(documentId),
            history = workspace.observeHistory(documentId).getSnapshot();
        find.setFlags({ wholeWord: true });
        drain();
        assert.equal(find.getSnapshot().wholeWord, true);
        assert.equal(find.getSnapshot().count, 2);
        assert.equal(find.getSnapshot().current, 1);
        assert.equal(view.getSnapshot().selectionSet, selected);
        assert.equal(workspace.document(documentId).revision, before.revision);
        assert.deepEqual(workspace.observeHistory(documentId).getSnapshot(), history);
        assert.equal(focused, 0);
        view.setSelection({ expectedRevision: before.revision, selection: { anchor: 5, head: 8 } });
        assert.equal(find.replaceCurrent("dog").status, "done");
        assert.equal(workspace.document(documentId), before);
        assert.equal(view.getSnapshot().selection.anchor, original.lastIndexOf("cat"));
        assert.equal(find.replaceCurrent("dog").status, "done");
        drain();
        assert.equal(workspace.document(documentId).revision, before.revision + 1);
        assert.equal(view.getSnapshot().selection.anchor, 0);
        assert.equal(view.getSnapshot().selection.head, 3);
        assert.equal(workspace.document(documentId).buffer.slice(0, original.length), "cat scatter cat_ dog");
        assert.equal(workspace.observeHistory(documentId).getSnapshot().undoDepth, history.undoDepth + 1);
        assert.equal(find.getSnapshot().wholeWord, true);
        assert.equal(find.getSnapshot().count, 1);
    } finally {
        find.dispose();
        view.dispose();
        assert.equal(tasks.size, 0);
        assert.equal(workspace.metrics().views, 0);
        assert.equal(workspace.metrics().subscriptions, 0);
        assert.equal(workspace.metrics().leases, 0);
    }
});

for (const lifetime of ["destroyed", "view-disposed"] as const)
    for (const composing of [false, true])
        test(`current replacement stays inert after ${lifetime} with composition ${composing}`, async (t) => {
            const workspace = new Workspace(),
                documentId = workspace.createTextResource({
                    title: "Source",
                    key: { scope: "find", resource: "source", variant: "working" },
                    text: "sample sample"
                }).documentId;
            const view = workspace.createDocumentView(documentId, { anchor: 0, head: 6 });
            let inactive = false;
            const { editor, drain } = findPane(view, {
                readOnly: true,
                input: () => (inactive && composing ? "composing" : "idle"),
                reveal: () => assert.equal(inactive, false, "Inactive view must not be revealed."),
                focus: () => assert.equal(inactive, false, "Inactive editor must not receive focus.")
            });
            const find = findController(workspace, editor);
            let stop = () => {};
            try {
                find.setQuery("sample");
                drain();
                assert.equal(find.getSnapshot().status, "ready");
                find.next();
                assert.notEqual(find.getSnapshot().current, null);
                inactive = true;
                let notifications = 0;
                stop = find.subscribe(() => {
                    notifications++;
                });
                if (lifetime === "destroyed") find.dispose();
                else view.dispose();
                const before = find.getSnapshot(),
                    document = workspace.document(documentId),
                    selected = view.getSnapshot(),
                    history = workspace.observeHistory(documentId).getSnapshot();
                if (lifetime !== "view-disposed") assert.equal(before.current, null);
                assert.equal(before.reason, null);
                notifications = 0;
                const returned = find.replaceCurrent("changed"),
                    after = find.getSnapshot();
                t.diagnostic(JSON.stringify({ lifetime, composing, returned, notifications, before, after }));
                assert.deepEqual(returned, { status: "stale" });
                assert.strictEqual(after, before);
                assert.equal(notifications, 0);
                assert.strictEqual(workspace.document(documentId).buffer, document.buffer);
                assert.equal(workspace.document(documentId).revision, document.revision);
                assert.deepEqual(view.getSnapshot(), selected);
                assert.deepEqual(workspace.observeHistory(documentId).getSnapshot(), history);
            } finally {
                stop();
                find.dispose();
                view.dispose();
                assert.equal(workspace.metrics().views, 0);
                assert.equal(workspace.metrics().subscriptions, 0);
                assert.equal(workspace.metrics().leases, 0);
            }
        });

test("case options retain raw Unicode matches and literal Replace All commits in one shared history entry", () => {
    const workspace = new Workspace(),
        original = "K k K_ 𐐀 𐐨 café café SS ß",
        documentId = workspace.createTextResource({
            title: "Source",
            key: { scope: "find", resource: "case", variant: "working" },
            text: original
        }).documentId;
    const view = workspace.createDocumentView(documentId),
        peer = workspace.createDocumentView(documentId);
    const { editor, tasks, drain } = findPane(view);
    const find = findController(workspace, editor),
        text = () => {
            const buffer = workspace.document(documentId).buffer;
            return buffer.slice(0, buffer.length);
        };
    try {
        find.setQuery("k");
        assert.equal(find.getSnapshot().matchCase, true);
        find.setFlags({ matchCase: false });
        drain();
        assert.equal(find.getSnapshot().count, 3);
        const before = workspace.document(documentId),
            history = workspace.observeHistory(documentId).getSnapshot();
        find.setFlags({ matchCase: false, wholeWord: true });
        drain();
        assert.equal(find.getSnapshot().count, 2);
        assert.equal(workspace.document(documentId), before);
        assert.deepEqual(workspace.observeHistory(documentId).getSnapshot(), history);
        view.setSelections({
            expectedRevision: before.revision,
            ranges: [
                { anchor: 0, head: 1 },
                { anchor: original.length, head: original.length }
            ]
        });
        const set = view.getSnapshot().selectionSet;
        assert.equal(find.replaceCurrent("x").status, "done");
        // A caret move while the updated match index is pending takes precedence.
        view.setSelection({
            expectedRevision: workspace.document(documentId).revision,
            selection: { anchor: 3, head: 3 }
        });
        const moved = view.getSnapshot().selectionSet;
        drain();
        assert.equal(text(), "x" + original.slice(1));
        assert.strictEqual(view.getSnapshot().selectionSet, moved);
        assert.equal(workspace.observeHistory(documentId).getSnapshot().undoDepth, history.undoDepth + 1);
        assert.equal(
            workspace.undo({ documentId, expectedRevision: workspace.document(documentId).revision }).status,
            "done"
        );
        drain();
        assert.equal(text(), original);
        assert.deepEqual(view.getSnapshot().selectionSet, set);
        find.setQuery("𐐨");
        drain();
        assert.equal(find.getSnapshot().count, 2);
        assert.equal(find.next().status, "done");
        assert.equal(view.getSnapshot().selection.anchor, original.indexOf("𐐀"));
        assert.equal(view.getSnapshot().selection.head, original.indexOf("𐐀") + 2);
        find.replaceAll("Ω");
        drain();
        assert.equal(text(), original.replace("𐐀", "Ω").replace("𐐨", "Ω"));
        assert.equal(
            workspace.undo({ documentId, expectedRevision: workspace.document(documentId).revision }).status,
            "done"
        );
        drain();
        assert.equal(text(), original);
        const many = "K k K_\n".repeat(1100);
        workspace.edit({
            documentId,
            expectedRevision: workspace.document(documentId).revision,
            origin: "human",
            edits: [{ from: 0, to: original.length, insert: many }]
        });
        find.setFlags({ matchCase: false, wholeWord: false });
        find.setQuery("k");
        drain();
        assert.equal(find.getSnapshot().count, 3300);
        view.setSelection({
            expectedRevision: workspace.document(documentId).revision,
            selection: { anchor: 0, head: 0 }
        });
        find.next(-1);
        assert.equal(view.getSnapshot().selection.anchor, many.lastIndexOf("K"));
        const revision = workspace.document(documentId).revision;
        view.setSelections({
            expectedRevision: revision,
            ranges: [view.getSnapshot().selection, { anchor: many.length, head: many.length }]
        });
        const complete = view.getSnapshot().selectionSet,
            depth = workspace.observeHistory(documentId).getSnapshot().undoDepth;
        find.replaceAll("x");
        assert.equal(workspace.document(documentId).revision, revision + 1);
        assert.equal(text(), "x x x_\n".repeat(1100));
        assert.equal(workspace.observeHistory(documentId).getSnapshot().undoDepth, depth + 1);
        find.setFlags({ wholeWord: true });
        drain();
        assert.equal(
            workspace.undo({ documentId, expectedRevision: workspace.document(documentId).revision }).status,
            "done"
        );
        drain();
        assert.equal(text(), many);
        assert.deepEqual(view.getSnapshot().selectionSet, complete);
    } finally {
        find.dispose();
        view.dispose();
        peer.dispose();
        assert.equal(tasks.size, 0);
        assert.equal(workspace.metrics().subscriptions, 0);
        assert.equal(workspace.metrics().leases, 0);
        assert.equal(workspace.metrics().views, 0);
    }
});

for (const change of ["permission", "read-only"] as const)
    test(`literal replacement respects ${change} changes and requires explicit retry`, () => {
        const workspace = new Workspace(),
            source = workspace.createTextResource({
                title: "Source",
                key: { scope: "find", resource: "authority", variant: "working" },
                text: "cat cat"
            });
        const view = workspace.createDocumentView(source.documentId);
        const { editor, tasks, drain } = findPane(view);
        const find = findController(workspace, editor);
        try {
            find.setQuery("cat");
            drain();
            view.setSelections({
                expectedRevision: 0,
                ranges: [
                    { anchor: 0, head: 3 },
                    { anchor: 7, head: 7 }
                ]
            });
            const before = workspace.document(source.documentId),
                selected = view.getSnapshot().selectionSet,
                history = workspace.observeHistory(source.documentId).getSnapshot(),
                idleSubscriptions = workspace.metrics().subscriptions;
            if (change === "permission") {
                const original = source.metadata.getSnapshot().capabilities;
                workspace.setCapabilities(source.documentId, { ...original, edit: ["host"] });
                find.replaceAll("dog");
                workspace.setCapabilities(source.documentId, original);
            } else {
                editor.setReadOnly(true);
                find.replaceAll("dog");
            }
            drain();
            const after = workspace.document(source.documentId);
            assert.equal(after.buffer.slice(0, after.buffer.length), "cat cat");
            assert.strictEqual(after.buffer, before.buffer);
            assert.equal(after.revision, before.revision);
            assert.deepEqual(view.getSnapshot().selectionSet, selected);
            assert.deepEqual(workspace.observeHistory(source.documentId).getSnapshot(), history);
            assert.equal(workspace.metrics().subscriptions, idleSubscriptions);
            assert.equal(find.getSnapshot().reason, "read-only");
            editor.setReadOnly(false);
            find.replaceAll("dog");
            assert.equal(workspace.document(source.documentId).buffer.slice(0, 7), "dog dog");
            drain();
            assert.equal(find.getSnapshot().reason, "replaced");
            assert.equal(find.getSnapshot().replacedCount, 2);
            assert.equal(find.getSnapshot().count, 0);
            assert.equal(workspace.observeHistory(source.documentId).getSnapshot().undoDepth, history.undoDepth + 1);
            assert.equal(workspace.metrics().subscriptions, idleSubscriptions);
            find.setQuery("dog");
            assert.equal(find.getSnapshot().replacedCount, 0);
            drain();
            find.replaceAll("dog");
            drain();
            assert.equal(find.getSnapshot().replacedCount, 2);
            assert.equal(workspace.metrics().subscriptions, idleSubscriptions);
            assert.equal(workspace.observeHistory(source.documentId).getSnapshot().undoDepth, history.undoDepth + 1);
        } finally {
            find.dispose();
            view.dispose();
            assert.equal(tasks.size, 0);
            assert.equal(workspace.metrics().subscriptions, 0);
            assert.equal(workspace.metrics().leases, 0);
        }
    });

for (const terminal of ["ready", "failed", "disposed"] as const)
    test(`unchanged regex transfer steps preserve snapshot identity and accumulated timing through ${terminal}`, async (t) => {
        const workspace = new Workspace(),
            documentId = workspace.createTextResource({
                title: "Source",
                key: { scope: "find", resource: "progress", variant: "working" },
                text: "catcat"
            }).documentId;
        const view = workspace.createDocumentView(documentId);
        let now = 0,
            calls = 0,
            disposed = false,
            late: ((step: SearchStep) => void) | undefined;
        const { editor, tasks, step } = findPane(view, { now: () => now });
        const backend: FindBackend = {
            dispose: () => {
                disposed = true;
            },
            replace: () => {
                throw new Error("Unexpected replacement.");
            },
            search: () => ({
                dispose: () => {},
                next: () => {
                    calls++;
                    now += calls === 52 ? 80 : calls;
                    if (calls === 51 && terminal === "failed")
                        throw new Error("Regular-expression search is unavailable in this host.");
                    if (calls === 51 && terminal === "disposed")
                        return new Promise<SearchStep>((resolve) => {
                            late = resolve;
                        });
                    return Promise.resolve({
                        done: calls === 53,
                        scanned: calls === 53 ? 6 : calls > 50 ? 3 : 0,
                        readUnits: 1,
                        matches: calls === 51 ? [{ from: 0, to: 3 }] : []
                    });
                }
            })
        };
        const find = findController(workspace, editor, { regularExpressionBackend: backend });
        find.setFlags({ regularExpression: true });
        const states: FindSnapshot[] = [],
            stop = find.subscribe(() => states.push(find.getSnapshot()));
        const tick = async () => {
            step();
            await Promise.resolve();
            await Promise.resolve();
        };
        try {
            find.setQuery("cat");
            const initial = find.getSnapshot();
            assert.equal(initial.reason, null);
            assert.equal("maxScanStepMs" in initial || "replaceTransactionMs" in initial, false);
            for (let i = 0; i < 50; i++) await tick();
            assert.equal(find.metrics().maxScanStepMs, 50);
            assert.equal(calls, 50);
            assert.equal(states.length, 1);
            assert.equal(find.getSnapshot(), initial);
            await tick();
            if (terminal === "ready") {
                const progress = find.getSnapshot();
                assert.equal(progress.count, 1);
                assert.equal(progress.scanned, 3);
                assert.equal(find.metrics().maxScanStepMs, 51);
                await tick();
                assert.equal(find.getSnapshot(), progress);
                assert.equal(states.length, 2);
                await tick();
                assert.equal(find.metrics().maxScanStepMs, 80);
                assert.equal(states.length, 3);
            } else if (terminal === "disposed") {
                find.dispose();
                const cancelled = find.getSnapshot();
                assert.equal(find.metrics().maxScanStepMs, 50);
                late!({ done: true, scanned: 6, readUnits: 0, matches: [{ from: 0, to: 3 }] });
                await tick();
                assert.equal(find.getSnapshot(), cancelled);
                assert.equal(states.length, 2);
            } else {
                assert.equal(find.getSnapshot().message, "Regular-expression search is unavailable in this host.");
                assert.equal(find.metrics().maxScanStepMs, 50);
                assert.equal(states.length, 2);
            }
            assert.equal(find.getSnapshot().status, terminal);
            assert.equal(tasks.size, 0);
            assert.equal(find.getSnapshot().reason, terminal === "failed" ? "search-failed" : null);
            t.diagnostic(
                JSON.stringify({
                    terminal,
                    transferSteps: 50,
                    publishedSnapshots: states.length,
                    maxScanStepMs: find.metrics().maxScanStepMs
                })
            );
        } finally {
            stop();
            find.dispose();
            assert.equal(find.getSnapshot().reason, null);
            assert.equal(find.getSnapshot().message, "");
            view.dispose();
            assert.equal(disposed, true);
            assert.equal(tasks.size, 0);
            assert.equal(workspace.metrics().subscriptions, 0);
            assert.equal(workspace.metrics().leases, 0);
        }
    });

function regexFixture(text: string, supplied = true) {
    const workspace = new Workspace(),
        source = workspace.createTextResource({
            title: "Source",
            key: { scope: "find", resource: "regex", variant: "working" },
            text
        });
    const view = workspace.createDocumentView(source.documentId),
        peer = workspace.createDocumentView(source.documentId);
    let focused = 0,
        composing = false,
        holdSecond = false,
        failPlan = false,
        backendDisposed = false;
    let badPlan: "range" | "empty" | undefined;
    const held: (() => void)[] = [],
        plans: { disposed: boolean; capture: FindQueryCapture }[] = [];
    const { editor, owner, tasks, step } = findPane(view, {
        input: () => (composing ? "composing" : "idle"),
        focus: () => {
            focused++;
        }
    });
    const backend: FindBackend = {
        dispose: () => {
            backendDisposed = true;
        },
        search: (capture) => {
            const raw = capture.buffer.slice(0, capture.buffer.length),
                ranges = [...regexMatches(raw, capture.query, capture.matchCase, capture.wholeWord)].map((m) => ({
                    from: m.index,
                    to: m.index + m[0].length
                }));
            return {
                next: () =>
                    Promise.resolve({ done: true, scanned: raw.length, readUnits: raw.length, matches: ranges }),
                dispose: () => {}
            };
        },
        replace: (capture, replacement, range) => {
            const raw = capture.buffer.slice(0, capture.buffer.length),
                matches = [...regexMatches(raw, capture.query, capture.matchCase, capture.wholeWord, range?.from ?? 0)];
            const edits = matches
                .filter((m) => !range || (m.index === range.from && m.index + m[0].length === range.to))
                .map((m) => ({ from: m.index, to: m.index + m[0].length, insert: regexReplacement(m, replacement) }));
            const job = { disposed: false, capture };
            plans.push(job);
            let index = 0,
                calls = 0;
            return {
                next: () => {
                    const value: FindPlanStep =
                        index < edits.length ? { done: false, edits: [edits[index++]!] } : { done: true, edits: [] };
                    calls++;
                    if (badPlan === "empty") return Promise.resolve({ done: true, edits: [] });
                    if (calls === 1 && badPlan === "range" && value.edits.length)
                        return Promise.resolve({ done: false, edits: [{ ...value.edits[0]!, from: 1 }] });
                    if (calls === 2 && failPlan) return Promise.reject(new Error("Synthetic plan failure."));
                    if (calls === 2 && holdSecond)
                        return new Promise<FindPlanStep>((resolve) => held.push(() => resolve(value)));
                    return Promise.resolve(value);
                },
                dispose: () => {
                    job.disposed = true;
                }
            };
        }
    };
    const find = findController(workspace, editor, supplied ? { regularExpressionBackend: backend } : {});
    const tick = async () => {
        step();
        await Promise.resolve();
        await Promise.resolve();
    };
    const drain = async () => {
        for (let turns = 0; turns < 100; turns++) {
            await tick();
            if (!tasks.size) return;
        }
        throw new Error("Find did not yield.");
    };
    return {
        workspace,
        source,
        view,
        peer,
        owner,
        editor,
        find,
        plans,
        tick,
        drain,
        text: () => {
            const b = workspace.document(source.documentId).buffer;
            return b.slice(0, b.length);
        },
        hold: () => {
            holdSecond = true;
        },
        fail: () => {
            failPlan = true;
        },
        focused: () => focused,
        tamper: (kind: "range" | "empty") => {
            badPlan = kind;
        },
        compose: () => {
            composing = true;
            editor.startComposition();
        },
        release: () => {
            held.splice(0).forEach((resolve) => resolve());
        },
        finish: () => {
            find.dispose();
            held.splice(0).forEach((resolve) => resolve());
            view.dispose();
            peer.dispose();
            assert.equal(backendDisposed, supplied);
            assert.equal(tasks.size, 0);
            assert.equal(workspace.metrics().subscriptions, 0);
            assert.equal(workspace.metrics().leases, 0);
        }
    };
}

test("selection-scoped matches follow edits and Replace All shares one undo across captured ranges", async () => {
    for (const regularExpression of [false, true]) {
        const f = regexFixture("cat cat cat cat");
        try {
            f.find.setInSelection(true);
            assert.equal(f.find.getSnapshot().inSelection, false);
            f.view.setSelections({
                expectedRevision: 0,
                ranges: [
                    { anchor: 7, head: 4 },
                    { anchor: 12, head: 15 }
                ]
            });
            f.find.setInSelection(true);
            f.find.setFlags({ regularExpression });
            f.find.setQuery(regularExpression ? "(c)at" : "cat");
            f.workspace.edit({
                documentId: f.source.documentId,
                expectedRevision: 0,
                origin: "human",
                edits: [{ from: 0, to: 0, insert: "x " }]
            });
            await f.drain();
            assert.equal(f.find.getSnapshot().count, 2);
            assert.deepEqual(f.find.matchesIn(0, 17), [
                { from: 6, to: 9 },
                { from: 14, to: 17 }
            ]);
            f.view.setSelection({ expectedRevision: 1, selection: { anchor: 2, head: 5 } });
            f.find.replaceCurrent("outside");
            assert.equal(f.text(), "x cat cat cat cat");
            f.find.replaceAll(regularExpression ? "$1ow" : "cow");
            await f.drain();
            assert.equal(f.text(), "x cat cow cat cow");
            f.workspace.undo({ documentId: f.source.documentId, expectedRevision: 2 });
            assert.equal(f.text(), "x cat cat cat cat");
            f.find.setInSelection(false);
            await f.drain();
            assert.equal(f.find.getSnapshot().count, 4);
        } finally {
            f.finish();
        }
    }
});

test("regex navigation waits for its search and drops the command if the selection changes", async () => {
    const f = regexFixture("cat dog cat");
    try {
        f.find.setFlags({ regularExpression: true });
        f.find.setQuery("c.t");
        const initial = f.view.getSnapshot().selectionSet;
        assert.deepEqual(f.find.next(1, { whenReady: true }), { status: "done", value: "queued" });
        f.find.next(-1, { whenReady: true });
        assert.equal(f.view.getSnapshot().selectionSet, initial);
        await f.drain();
        assert.partialDeepStrictEqual(f.view.getSnapshot().selection, { anchor: 8, head: 11 });

        f.find.setQuery("d.g");
        f.find.next(1, { whenReady: true });
        f.view.setSelection({ expectedRevision: 0, selection: { anchor: 2, head: 2 } });
        await f.drain();
        assert.partialDeepStrictEqual(f.view.getSnapshot().selection, { anchor: 2, head: 2 });
    } finally {
        f.finish();
    }
});

test("async regex find advances empty matches, accepts manual overlaps and preserves shared complete-set undo", async () => {
    const original = "😀x\r\nlast";
    const f = regexFixture(original);
    try {
        f.find.setFlags({ regularExpression: true });
        f.find.setQuery("(?:)");
        await f.drain();
        assert.equal(f.find.getSnapshot().count, 9);
        assert.deepEqual(f.find.matchesIn(1, 3), [{ from: 2, to: 2 }]);
        assert.deepEqual(f.find.matchesIn(9, 9), [{ from: 9, to: 9 }]);
        for (const head of [0, 2, 3, 4, 5, 6, 7, 8, 9, 0]) {
            assert.equal(f.find.next().status, "done");
            const selection = f.view.getSnapshot().selection;
            assert.deepEqual([selection.anchor, selection.head], [head, head]);
        }
        f.view.setSelections({
            expectedRevision: 0,
            ranges: [
                { anchor: 0, head: 0 },
                { anchor: 3, head: 3 }
            ]
        });
        const selected = f.view.getSnapshot().selectionSet;
        assert.deepEqual(f.find.replaceCurrent("<>"), { status: "done", value: "queued" });
        await f.drain();
        assert.equal(f.text(), "<>" + original);
        assert.equal(f.workspace.observeHistory(f.source.documentId).getSnapshot().undoDepth, 1);
        assert.equal(f.view.getSnapshot().selection.head, 4);
        f.workspace.undo({
            documentId: f.source.documentId,
            expectedRevision: f.workspace.document(f.source.documentId).revision
        });
        await f.drain();
        assert.equal(f.text(), original);
        assert.deepEqual(f.view.getSnapshot().selectionSet, selected);
        const before = f.workspace.observeHistory(f.source.documentId).getSnapshot();
        f.find.replaceCurrent("$&");
        await f.drain();
        assert.deepEqual(f.workspace.observeHistory(f.source.documentId).getSnapshot(), before);
        assert.equal(f.view.getSnapshot().selection.head, 2);
        f.find.replaceCurrent("$&");
        await f.drain();
        assert.equal(f.view.getSnapshot().selection.head, 3);
        assert.equal(f.text(), original);
    } finally {
        f.finish();
    }
    const overlap = regexFixture("aaa");
    try {
        overlap.find.setFlags({ regularExpression: true });
        overlap.find.setQuery("aa");
        await overlap.drain();
        overlap.view.setSelections({
            expectedRevision: 0,
            ranges: [
                { anchor: 1, head: 3 },
                { anchor: 0, head: 0 }
            ]
        });
        const selected = overlap.view.getSnapshot().selectionSet;
        overlap.find.replaceCurrent("x");
        await overlap.drain();
        assert.equal(overlap.text(), "ax");
        overlap.workspace.undo({
            documentId: overlap.source.documentId,
            expectedRevision: overlap.workspace.document(overlap.source.documentId).revision
        });
        await overlap.drain();
        assert.equal(overlap.text(), "aaa");
        assert.deepEqual(overlap.view.getSnapshot().selectionSet, selected);
    } finally {
        overlap.finish();
    }
});

test("regex replacement keeps the configured flags and starts with the revealed match", async () => {
    const f = regexFixture("alpha beta beta_ BETA");
    try {
        f.find.setFlags({ wholeWord: true });
        f.find.setFlags({ matchCase: false });
        f.find.setFlags({ regularExpression: true });
        f.find.setQuery("beta");
        await f.drain();
        const state = f.find.getSnapshot();
        assert.equal(state.wholeWord, true);
        assert.equal(state.matchCase, false);
        assert.equal(state.regularExpression, true);
        assert.equal(state.count, 2);
        f.view.setSelection({ expectedRevision: 0, selection: { anchor: 7, head: 8 } }); // Only the "e" in the first match.
        assert.equal(f.find.replaceCurrent("x").status, "done");
        await f.drain();
        assert.equal(f.find.getSnapshot().reason, null);
        assert.equal(f.view.getSnapshot().selection.anchor, 17);
        assert.equal(f.workspace.document(f.source.documentId).revision, 0);
        f.view.setSelection({ expectedRevision: 0, selection: { anchor: 0, head: 5 } });
        assert.equal(f.find.replaceCurrent("x").status, "done");
        assert.equal(f.view.getSnapshot().selection.anchor, 6);
        assert.equal(f.workspace.document(f.source.documentId).revision, 0);
        assert.equal(f.find.replaceCurrent("x").status, "done");
        await f.drain();
        assert.equal(f.text(), "alpha x beta_ BETA");
        const selected = f.view.getSnapshot().selection;
        assert.deepEqual([selected.anchor, selected.head], [14, 18]);
        assert.equal(f.find.replaceCurrent("x").status, "done");
        await f.drain();
        assert.equal(f.text(), "alpha x beta_ x");
    } finally {
        f.finish();
    }
});

test("partial async regex plans respect selection, revision, composition, authority, option and view lifetime changes", async () => {
    for (const change of [
        "selection",
        "forwarded edit",
        "composition",
        "authority",
        "options",
        "view",
        "focus"
    ] as const) {
        const f = regexFixture("cat cat");
        try {
            f.find.setFlags({ regularExpression: true });
            f.find.setQuery("cat");
            await f.drain();
            f.view.setSelections({
                expectedRevision: 0,
                ranges: [
                    { anchor: 0, head: 0 },
                    { anchor: 7, head: 7 }
                ]
            });
            f.hold();
            const beforeFocus = f.focused();
            f.find.replaceAll("dog");
            await f.tick();
            await f.tick();
            assert.equal(f.find.getSnapshot().status, "replacing");
            assert.equal(f.text(), "cat cat");
            if (change === "focus") {
                assert.equal(f.source.metadata.getSnapshot().inputPending, true);
                assert.deepEqual(
                    f.workspace.edit({
                        documentId: f.source.documentId,
                        expectedRevision: 0,
                        origin: "agent",
                        edits: [{ from: 0, to: 1, insert: "x" }]
                    }),
                    { status: "refused", reason: "input-pending" }
                );
            }
            if (change === "selection")
                f.view.setSelections({
                    expectedRevision: 0,
                    ranges: [
                        { anchor: 0, head: 0 },
                        { anchor: 6, head: 6 }
                    ]
                });
            if (change === "forwarded edit") {
                assert.deepEqual(
                    f.workspace.edit({
                        documentId: f.source.documentId,
                        expectedRevision: 0,
                        origin: "human",
                        view: f.view,
                        edits: [{ from: 7, to: 7, insert: " human" }]
                    }),
                    { status: "refused", reason: "input-pending" }
                );
            }
            if (change === "composition") f.compose();
            if (change === "authority")
                f.workspace.setCapabilities(f.source.documentId, { edit: ["host"], save: true });
            if (change === "options") f.find.setFlags({ regularExpression: false });
            if (change === "view") f.view.dispose();
            if (change === "focus") f.owner.dispatchEvent(new Event("focusin"));
            f.release();
            await Promise.resolve();
            await f.drain();
            assert.equal(f.source.metadata.getSnapshot().inputPending, false, change);
            const replaced = change === "forwarded edit" || change === "focus";
            assert.equal(f.text(), replaced ? "dog dog" : "cat cat", change);
            assert.equal(
                f.workspace.observeHistory(f.source.documentId).getSnapshot().undoDepth,
                replaced ? 1 : 0,
                change
            );
            assert.equal(f.focused(), beforeFocus, change);
            assert.equal(f.plans[0]!.disposed, true, change);
            assert.equal(
                f.find.getSnapshot().reason,
                {
                    selection: "cancelled",
                    "forwarded edit": "replaced",
                    composition: "input-pending",
                    authority: "read-only",
                    options: "cancelled",
                    view: "view-unavailable",
                    focus: "replaced"
                }[change],
                change
            );
            if (change === "composition") {
                assert.deepEqual(f.find.next(), { status: "refused", reason: "input-pending" });
                assert.equal(f.find.getSnapshot().reason, "input-pending");
                assert.notEqual(f.find.replaceCurrent("dog").status, "done");
                assert.equal(f.find.getSnapshot().reason, "input-pending");
            }
        } finally {
            f.finish();
        }
    }
});

test("a held replacement reply cannot edit a replacement document in the same pane", async () => {
    const f = regexFixture("cat cat");
    const replacement = f.workspace.createTextResource({
        title: "New source",
        key: { scope: "find", resource: "replacement", variant: "working" },
        text: "cat cat"
    });
    const view = f.workspace.createDocumentView(replacement.documentId);
    try {
        f.find.setFlags({ regularExpression: true });
        f.find.setQuery("cat");
        await f.drain();
        f.hold();
        f.find.replaceAll("dog");
        await f.tick();
        await f.tick();
        assert.equal(f.find.getSnapshot().status, "replacing");
        f.find.dispose();
        const next = findController(f.workspace, { ...f.editor, view });
        try {
            next.setQuery("cat");
            await f.drain();
            const ready = next.getSnapshot(),
                selected = view.getSnapshot(),
                original = f.workspace.document(replacement.documentId);
            assert.equal(ready.count, 2);
            f.release();
            await f.drain();
            assert.equal(f.find.getSnapshot().status, "disposed");
            assert.equal(next.getSnapshot(), ready);
            assert.equal(view.getSnapshot(), selected);
            assert.equal(f.workspace.document(replacement.documentId), original);
            assert.equal(f.workspace.observeHistory(replacement.documentId).getSnapshot().undoDepth, 0);
            assert.equal(f.text(), "cat cat");
        } finally {
            next.dispose();
        }
    } finally {
        view.dispose();
        f.finish();
    }
});

test("missing backend, syntax errors and failed or mismatched plans cannot publish partial edits", async () => {
    const absent = regexFixture("cat", false);
    try {
        absent.find.setFlags({ regularExpression: true });
        absent.find.setQuery("cat");
        await absent.drain();
        assert.equal(absent.find.getSnapshot().status, "failed");
        assert.equal(absent.find.getSnapshot().count, 0);
        assert.equal(absent.text(), "cat");
        assert.equal(absent.find.getSnapshot().reason, "backend-unavailable");
        absent.find.setFlags({ regularExpression: false });
        assert.equal(absent.find.getSnapshot().reason, null);
        await absent.drain();
        assert.equal(absent.find.getSnapshot().status, "ready");
        assert.equal(absent.find.getSnapshot().count, 1);
        absent.find.setQuery("");
        assert.equal(absent.find.getSnapshot().reason, null);
        assert.equal(absent.find.getSnapshot().message, "");
    } finally {
        absent.finish();
    }
    const f = regexFixture("cat cat");
    try {
        f.find.setFlags({ regularExpression: true });
        f.find.setQuery("(");
        await f.drain();
        assert.equal(f.find.getSnapshot().status, "failed");
        assert.equal(f.find.getSnapshot().reason, "invalid-pattern");
        f.find.setQuery("cat");
        await f.drain();
        f.fail();
        f.find.replaceAll("dog");
        await f.drain();
        assert.equal(f.text(), "cat cat");
        assert.equal(f.find.getSnapshot().status, "ready");
        assert.match(f.find.getSnapshot().message, /failure/);
        assert.equal(f.find.getSnapshot().reason, "replacement-failed");
        assert.equal(f.workspace.observeHistory(f.source.documentId).getSnapshot().undoDepth, 0);
        assert.equal(f.plans[0]!.disposed, true);
        assert.ok(Object.isFrozen(f.find.matchesIn(0, 7)));
        assert.equal(f.find.next().status, "done");
        assert.equal(f.find.getSnapshot().reason, null);
        assert.equal(f.find.getSnapshot().message, "");
    } finally {
        f.finish();
    }
    const wrong = regexFixture("cat cat");
    try {
        wrong.find.setFlags({ regularExpression: true });
        wrong.find.setQuery("cat");
        await wrong.drain();
        wrong.tamper("range");
        wrong.find.replaceAll("dog");
        await wrong.drain();
        assert.equal(wrong.text(), "cat cat");
        assert.match(wrong.find.getSnapshot().message, /captured search/);
        assert.equal(wrong.workspace.observeHistory(wrong.source.documentId).getSnapshot().undoDepth, 0);
        assert.equal(wrong.find.getSnapshot().reason, "replacement-failed");
        wrong.view.setSelection({ expectedRevision: 0, selection: { anchor: 0, head: 3 } });
        wrong.tamper("empty");
        wrong.find.replaceCurrent("dog");
        await wrong.drain();
        assert.equal(wrong.find.getSnapshot().reason, "replacement-failed");
        assert.equal(wrong.workspace.document(wrong.source.documentId).revision, 0);
    } finally {
        wrong.finish();
    }
});
