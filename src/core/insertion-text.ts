import { indentText, indentUnits, leadingColumns, validateTabSize } from "./indentation.ts";
import { invalidRange, isNonNegativeInteger, isOffset } from "./bounds.ts";
import { applyTextEdits } from "./changes.ts";
import { lineEnding } from "./newlines.ts";
import { PositionMap } from "./positions.ts";
import { partitionPoint } from "./bound-search.ts";
import type { TextBuffer } from "./text-buffer.ts";
import type { Affinity, PositionMapping } from "./positions.ts";

export type InsertionIndentation = Readonly<{ tabSize: number; insertSpaces: boolean }>;
export type InsertionContext = InsertionIndentation & Readonly<{ columns: number; lineEnding: "\n" | "\r\n" }>;
export type InsertionMarkerIndentation = Readonly<{ sourceColumns: number; columns: number }>;
export type InsertionText = Readonly<{
    text: string;
    mapping: PositionMapping;
    /** Annotation positions stay before line breaks and can exclude newly added indentation.
     * Positions inside whitespace compressed to a tab snap to its requested boundary. */
    mapPosition: (offset: number, affinity?: Affinity) => number;
    markerIndentation: (offset: number) => InsertionMarkerIndentation | undefined;
}>;

/** Read only leading whitespace before the insertion, in bounded source slices. */
export function insertionContext(
    buffer: TextBuffer,
    offset: number,
    indentation: InsertionIndentation
): InsertionContext {
    validateTabSize(indentation.tabSize);
    const line = buffer.lineAt(offset),
        start = buffer.offsetAt(line);
    let columns = 0;
    for (let at = start; at < offset; at += 4096) {
        const value = buffer.slice(at, Math.min(offset, at + 4096));
        const prefix = leadingColumns(value, 0, value.length, indentation.tabSize, columns);
        columns = prefix.column;
        if (prefix.offset < value.length) break;
    }
    return Object.freeze({
        tabSize: indentation.tabSize,
        insertSpaces: indentation.insertSpaces,
        columns,
        lineEnding: lineEnding(buffer, line)
    });
}

/** Preserve the first line and relative indentation, adding the insertion line's indentation
 * to subsequent lines. Normalize their leading whitespace and LF/CRLF endings only. */
export function adjustInsertionText(
    value: string,
    context: InsertionContext,
    maxUnits = Number.MAX_SAFE_INTEGER
): InsertionText {
    return reindentInsertionText(value, 0, context, maxUnits);
}
/** Transfer editor-generated newline indentation between captured insertion contexts. */
export function reindentInsertionText(
    value: string,
    sourceColumns: number,
    context: InsertionContext,
    maxUnits = Number.MAX_SAFE_INTEGER
): InsertionText {
    validateTabSize(context.tabSize);
    if (
        !isNonNegativeInteger(context.columns) ||
        !isNonNegativeInteger(sourceColumns) ||
        !isNonNegativeInteger(maxUnits)
    )
        invalidRange("insertion text context or limit");
    const changes: { from: number; to: number; insert: string | number }[] = [];
    const runs: { from: number; to: number; columns: number; tabEnds: number[] }[] = [];
    let length = value.length;
    for (let end = value.indexOf("\n"); end >= 0; end = value.indexOf("\n", end + 1)) {
        const from = end > 0 && value[end - 1] === "\r" ? end - 1 : end;
        if (end + 1 - from !== context.lineEnding.length) {
            changes.push({ from, to: end + 1, insert: context.lineEnding });
            length += context.lineEnding.length - (end + 1 - from);
        }
        const tabEnds: number[] = [];
        const prefix = leadingColumns(value, end + 1, value.length, context.tabSize, 0, tabEnds);
        const to = prefix.offset;
        const columns = Math.max(0, prefix.column + context.columns - sourceColumns);
        if (!Number.isSafeInteger(columns)) invalidRange("insertion limit");
        runs.push({ from: end + 1, to, columns, tabEnds });
        const { tabs, spaces } = indentUnits(0, columns, context.tabSize, context.insertSpaces);
        let same = to - end - 1 === tabs + spaces;
        for (let i = end + 1; same && i < to; i++) same = value[i] === (i - end - 1 < tabs ? "\t" : " ");
        if (!same) {
            changes.push({ from: end + 1, to, insert: columns });
            length += tabs + spaces - (to - end - 1);
        }
    }
    // Validate the final size before constructing any expanded indentation. Later CRLF
    // contractions can offset earlier growth, so intermediate lengths are not limits.
    if (!Number.isSafeInteger(length) || length > maxUnits) invalidRange("insertion limit");
    const indents = new Map<number, string>();
    const edits = changes.map((change) => {
        const columns = change.insert;
        if (typeof columns === "string") return { ...change, insert: columns };
        let insert = indents.get(columns);
        if (insert === undefined) {
            insert = indentText(indentUnits(0, columns, context.tabSize, context.insertSpaces));
            indents.set(columns, insert);
        }
        return { from: change.from, to: change.to, insert };
    });
    const mapping = new PositionMap(value.length, edits),
        breaks = changes.filter((change) => typeof change.insert === "string");
    const preceding = <T extends { from: number }>(items: readonly T[], offset: number): T | undefined => {
        return items[partitionPoint(items.length, (index) => items[index]!.from <= offset) - 1];
    };
    const sourceColumn = (run: (typeof runs)[number], offset: number) => {
        const low = partitionPoint(run.tabEnds.length / 2, (index) => run.tabEnds[index * 2]! <= offset);
        return low ? run.tabEnds[(low - 1) * 2 + 1]! + offset - run.tabEnds[(low - 1) * 2]! : offset - run.from;
    };
    const mapPosition = (offset: number, affinity: Affinity = "after"): number => {
        if (!isOffset(offset, value.length) || (affinity !== "before" && affinity !== "after"))
            invalidRange("insertion marker");
        const run = preceding(runs, offset);
        if (run && offset <= run.to) {
            const start = mapping.map(run.from, "before").offset;
            if (offset === run.from && affinity === "before") return start;
            const columns = Math.max(0, context.columns - sourceColumns + sourceColumn(run, offset));
            if (context.insertSpaces) return start + columns;
            const tabs = Math.floor(run.columns / context.tabSize),
                tabColumns = tabs * context.tabSize;
            return (
                start +
                (columns < tabColumns
                    ? (affinity === "after" ? Math.ceil : Math.floor)(columns / context.tabSize)
                    : tabs + columns - tabColumns)
            );
        }
        const ending = preceding(breaks, offset);
        return ending && offset < ending.to
            ? mapping.map(ending.from, "before").offset
            : mapping.map(offset, affinity).offset;
    };
    const markerIndentation = (offset: number): InsertionMarkerIndentation | undefined => {
        const run = preceding(runs, offset);
        if (!run || offset > run.to) return;
        const raw = sourceColumn(run, offset),
            columns = Math.max(0, context.columns - sourceColumns + raw),
            tabColumns = Math.floor(run.columns / context.tabSize) * context.tabSize;
        return Object.freeze({
            sourceColumns: raw,
            columns:
                !context.insertSpaces && columns < tabColumns
                    ? Math.ceil(columns / context.tabSize) * context.tabSize
                    : columns
        });
    };
    return Object.freeze({
        text: edits.length ? applyTextEdits(value, edits) : value,
        mapping,
        mapPosition,
        markerIndentation
    });
}
