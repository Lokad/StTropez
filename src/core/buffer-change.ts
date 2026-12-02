import type { TextBuffer } from "./text-buffer.ts";

type TextSource = string | TextBuffer;
export type ScanWork = { work: number; yielded: number; readUnits: number };

export function charge(stats: ScanWork, units = 1): boolean {
    stats.work += units;
    if (stats.work - stats.yielded < 256) return false;
    stats.yielded = stats.work;
    return true;
}

// A shared immutable span can skip many equal rows, even when an independently
// restored edge is the first thing encountered. Independent text uses bounded reads.
export function* commonText(
    a: TextSource,
    b: TextSource,
    from: number,
    to: number,
    otherFrom: number,
    otherTo: number,
    atStart: boolean,
    stats?: ScanWork,
    storageOnly = false
): Generator<void, number> {
    const block = stats ? 256 : 8192;
    const limit = Math.min(to - from, otherTo - otherFrom);
    let common = 0,
        nextShared = 0;
    while (common < limit) {
        if (
            typeof a !== "string" &&
            typeof b !== "string" &&
            common >= nextShared &&
            (common === 0 || limit - common > block)
        ) {
            const bounds = atStart
                ? { from: from + common, to, otherFrom: otherFrom + common, otherTo }
                : { from, to: to - common, otherFrom, otherTo: otherTo - common };
            let shared = 0;
            for (const length of a.sharedEdge(b, atStart ? "start" : "end", bounds)) {
                shared = length;
                if (stats && charge(stats)) yield;
            }
            common += shared;
            if (common === limit || storageOnly) break;
            nextShared = common + (nextShared === 0 ? block : 4096);
        }
        const length = Math.min(block, limit - common);
        const x = atStart ? from + common : to - common - length,
            y = atStart ? otherFrom + common : otherTo - common - length;
        const left = a.slice(x, x + length),
            right = b.slice(y, y + length);
        if (stats) {
            stats.readUnits += length * 2;
            if (charge(stats, length * 2)) yield;
        }
        if (left !== right) {
            let matched = 0;
            while (left[atStart ? matched : length - matched - 1] === right[atStart ? matched : length - matched - 1])
                matched++;
            return common + matched;
        }
        common += length;
    }
    return common;
}

export function replacementSpan(before: TextSource, after: TextSource, storageOnly = false) {
    function edge(start: number, atStart: boolean) {
        const cursor = commonText(
            before,
            after,
            start,
            before.length,
            start,
            after.length,
            atStart,
            undefined,
            storageOnly
        );
        let step = cursor.next();
        while (!step.done) step = cursor.next();
        return step.value;
    }
    const from = before === after ? before.length : edge(0, true);
    const suffix = edge(from, false);
    return { from, to: before.length - suffix, insertedLength: after.length - suffix - from };
}
