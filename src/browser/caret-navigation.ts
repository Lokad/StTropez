import { clamp } from "../core/bounds.ts";
import type { Affinity } from "../core/positions.ts";
import type { Selection, SelectionSet } from "../core/selections.ts";
import type { TextBuffer } from "../core/text-buffer.ts";
import { partitionPoint } from "../core/bound-search.ts";
import { viewportPadding, type MountedViewport, type ViewportSnapshot } from "./viewport.ts";

export type VisualColumns = Readonly<{ head: number | undefined; anchor?: number | undefined }>;

export function moved(range: Selection, offset: number, extend: boolean, affinity: Affinity = "after"): Selection {
    return {
        anchor: extend ? range.anchor : offset, head: offset,
        anchorAffinity: extend ? range.anchorAffinity ?? "after" : affinity, headAffinity: affinity,
    };
}

/** Compute one command’s destinations against its captured layout. The editor owns the commit. */
export function createVerticalMovement(navigation: MountedViewport["navigation"], state: ViewportSnapshot,
    buffer: TextBuffer, set: SelectionSet, direction: -1 | 1, page: boolean, extend: boolean, add: boolean,
    prior: readonly (VisualColumns | undefined)[] | undefined) {
    const columns: (VisualColumns | undefined)[] = [];
    const count = page && state.lineHeight > 0 ? Math.max(1, Math.floor(state.height / state.lineHeight) - 1) : 1;
    type CellRow = { from: number; to: number; stops?: number[]; offsets?: number[] };
    const cells = new Map<number, CellRow | null>();
    const tabSize = navigation.tabSize();
    const fixed = navigation.fixedPitch();
    let pageDelta = 0;

    // Independent glyph advances can be shared across rows. Contextual scripts and styled runs need native layout.
    function fixedRow(line: number) {
        if (tabSize === undefined || navigation.styledRow(line)) return;
        let span = cells.get(line);
        if (span === undefined) {
            const row = buffer.line(line);
            span = null;
            if (row.to - row.from <= 512) {
                const text = row.text;
                if (fixed && !/[^ -~]/.test(text)) span = row;
                else if (!/[^\t -~\p{Script=Latin}\p{Script=Han}\p{Punctuation}\p{Currency_Symbol}\p{Math_Symbol}\p{Extended_Pictographic}°²µ]/u.test(text)) {
                    const stops = [0];
                    const offsets = /[\ud800-\udbff]/.test(text) ? [0] : undefined;
                    const tab = tabSize * (fixed ? 1 : navigation.characterCells(" "));
                    let cell = 0, units = 0;
                    for (const c of text) {
                        if (c === "\t") cell = (Math.floor(cell / tab + 1e-8) + 1) * tab;
                        else cell += fixed && c <= "~" ? 1 : navigation.characterCells(c);
                        stops.push(cell);
                        units += c.length;
                        offsets?.push(units);
                    }
                    span = { from: row.from, to: row.to, stops, ...(offsets && { offsets }) };
                }
            }
            cells.set(line, span);
        }
        return span;
    }
    function columnAt(line: number, offset: number, affinity: Affinity | undefined) {
        const span = fixedRow(line);
        if (!span) return navigation.columnAt(offset, affinity);
        const units = Math.min(span.to, offset) - span.from;
        const index = span.offsets ? partitionPoint(span.offsets.length, i => span.offsets![i]! < units) : units;
        return viewportPadding + (span.stops?.[index] ?? index) * state.columnWidth;
    }
    function caretAt(line: number, column: number) {
        const span = fixedRow(line);
        if (!span) return navigation.caretAtColumn(line, column);
        const cell = (column - viewportPadding) / state.columnWidth;
        const { stops } = span;
        const index = stops ? partitionPoint(stops.length - 1, i => (stops[i]! + stops[i + 1]!) / 2 <= cell + 1e-8)
            : Math.round(cell);
        const offset = clamp(span.from + (span.offsets?.[index] ?? index), span.from, span.to);
        const affinity: Affinity = offset === span.to && offset > span.from ? "before" : "after";
        return { offset, affinity };
    }
    function move(range: Selection): Selection {
        const at = columns.length;
        const line = buffer.lineAt(range.head);
        const next = navigation.navigationLine(line, direction, count, page);
        if (at === set.primary) pageDelta = (navigation.visualRowAt(next) - navigation.visualRowAt(line)) * state.lineHeight;
        if (next === line) {
            columns.push(prior?.[at]);
            return add ? range : moved(range, direction < 0 ? 0 : buffer.length, extend);
        }
        const previous = prior?.[at];
        const column = previous?.head ?? columnAt(line, range.head, range.headAffinity);
        const hit = column === undefined ? undefined : caretAt(next, column);
        // Both ends can clamp to the same caret on a short row. Keep their goals for the next copy.
        if (add && (range.head !== range.anchor || previous?.anchor !== undefined)) {
            const anchorLine = buffer.lineAt(range.anchor);
            const targetLine = navigation.navigationLine(anchorLine, direction, count, page);
            const anchor = previous?.anchor ?? columnAt(anchorLine, range.anchor, range.anchorAffinity);
            const anchorHit = anchor !== undefined && targetLine !== anchorLine ? caretAt(targetLine, anchor) : undefined;
            columns.push({ head: column, anchor });
            return hit && anchorHit ? {
                head: hit.offset, headAffinity: hit.affinity, anchor: anchorHit.offset, anchorAffinity: anchorHit.affinity,
            } : range;
        }
        columns.push({ head: column });
        return hit ? moved(range, hit.offset, extend, hit.affinity) : range;
    }
    return { move, columns, pageDelta: () => pageDelta };
}
