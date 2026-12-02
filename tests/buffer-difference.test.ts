import { bufferReads } from "./buffer-reads.ts";
import test from "node:test";
import { nextSeed } from "./fixtures/workloads.ts";
import assert from "node:assert/strict";
import { TextBuffer, textDifference } from "../src/index.ts";
test("shared-edge planning isolates a small edit between shared ranges and handles version-only undo", () => {
    const before = TextBuffer.from("const value = 1;\r\n".repeat(10_000)),
        after = before.replace(123456, 123456, "😀\r\n");
    assert.deepEqual(textDifference(before, after), { from: 123456, to: 123456, insert: "😀\r\n" });
    assert.deepEqual(textDifference(after, before), { from: 123456, to: 123460, insert: "" });
    assert.deepEqual(textDifference(before, before), null);
    assert.deepEqual(textDifference(TextBuffer.from("abc"), TextBuffer.from("abc")), null);
    assert.deepEqual(textDifference(TextBuffer.from("abc"), TextBuffer.from("axc")), { from: 1, to: 2, insert: "x" });
    assert.equal(bufferReads(before).textExports, 0);
    assert.equal(bufferReads(after).textExports, 0);
});

test("fragmented versions with shared text need no text reads", () => {
    const before = TextBuffer.from("x".repeat(300000));
    let after = before;
    for (let i = 1; i <= 200; i++) {
        const at = i * 1000;
        after = after.replace(at, at, "y".repeat(65)).replace(at, at + 65, "");
    }
    assert.equal(textDifference(before, after), null);
    assert.deepEqual(bufferReads(before), { textExports: 0, sliceUnits: 0 });
    assert.deepEqual(bufferReads(after), bufferReads(before));
});
test("generated raw incremental edits, batched changes and older immutable versions remain exactly equivalent", () => {
    let buffer = TextBuffer.from("\ufeffhead\r\n😀 café\ntail");
    const history = [buffer];
    let seed = 17;
    const next = (n: number) => {
            seed = nextSeed(seed);
            return seed % n;
        },
        alphabet = ["\r\n", "😀", "\ud800", "東京", "é", "", "x"];
    for (let revision = 1; revision <= 80; revision++) {
        const from = next(buffer.length + 1),
            to = from + next(buffer.length - from + 1);
        const after =
            revision % 7 === 0
                ? history[next(history.length)]!
                : buffer.apply([
                      { from, to, insert: alphabet[next(alphabet.length)]! },
                      ...(to < buffer.length ? [{ from: buffer.length, to: buffer.length, insert: "\r\n" }] : [])
                  ]).buffer;
        const change = textDifference(buffer, after);
        const reconstructed = change ? buffer.replace(change.from, change.to, change.insert) : buffer;
        assert.equal(reconstructed.slice(0, after.length), after.slice(0, after.length));
        assert.equal(reconstructed.lineCount, after.lineCount);
        history.push(after);
        buffer = after;
    }
});
