import { replacementSpan } from "./buffer-change.ts";
import { invalidRange, isNonNegativeInteger } from "./bounds.ts";
import type { TextBuffer } from "./text-buffer.ts";

/** Offsets are UTF-16 code units in the original document. Ranges are half-open. */
export interface TextEdit {
    readonly from: number;
    readonly to: number;
    readonly insert: string;
    /** First edit of a paired whole-line move produced by the language planner. */
    readonly lineMove?: true;
}

const changesLength = (edit: TextEdit) => edit.to - edit.from !== edit.insert.length;

/** Compare the replacement with its validated range in the source. */
export function changesText(buffer: TextBuffer, edit: TextEdit): boolean {
    return changesLength(edit) || buffer.slice(edit.from, edit.to) !== edit.insert;
}

export function changedTextEdits(buffer: TextBuffer, edits: readonly TextEdit[]): readonly TextEdit[] {
    if (edits.every((edit) => typeof edit?.insert === "string" && changesLength(edit))) return edits;
    // Check original ranges before a content comparison can discard an overlapping no-op.
    validateTextEdits(buffer.length, edits);
    return edits.filter((edit) => changesText(buffer, edit));
}

export function validateTextEdits(length: number, edits: readonly TextEdit[]): void {
    if (!isNonNegativeInteger(length)) invalidRange("document length");
    let start = 0,
        end = 0;
    for (const edit of edits) {
        if (typeof edit?.insert !== "string") throw new TypeError("Supply insert as a string on each edit.");
        const { from, to } = edit;
        const error =
            !Number.isSafeInteger(from) || !Number.isSafeInteger(to)
                ? "Use integer offsets."
                : from < 0 || to > length
                  ? "Edit outside the document."
                  : to < from
                    ? "Edit end precedes its start."
                    : from < start
                      ? "Sort edits by start offset."
                      : from < end
                        ? "Edit ranges overlap."
                        : undefined;
        if (error) throw Object.assign(new RangeError(error), { code: "invalid-edit-ranges" });
        start = from;
        end = to;
    }
}

/** Apply a sorted, non-overlapping batch atomically. No edit is relative to another edit. */
export function applyTextEdits(text: string, edits: readonly TextEdit[]): string {
    validateTextEdits(text.length, edits);
    let cursor = 0;
    const parts: string[] = [];
    for (const edit of edits) {
        parts.push(text.slice(cursor, edit.from), edit.insert);
        cursor = edit.to;
    }
    parts.push(text.slice(cursor));
    return parts.join("");
}

/** Minimal single replacement for explicit whole-text boundaries such as native input or canonical saves. */
export function textDifference(before: string | TextBuffer, after: string | TextBuffer): TextEdit | null {
    if (before === after) return null;
    const { from, to, insertedLength } = replacementSpan(before, after);
    return from === to && !insertedLength
        ? null
        : Object.freeze({ from, to, insert: after.slice(from, from + insertedLength) });
}

/** Hosts can submit a whole file. Compare its edges without flattening a fragmented buffer. */
export function compactDocumentEdit(before: TextBuffer, edits: readonly TextEdit[]): readonly TextEdit[] {
    const edit = edits[0];
    if (
        edits.length !== 1 ||
        !edit ||
        edit.from !== 0 ||
        edit.to !== before.length ||
        !before.length ||
        !edit.insert.length
    )
        return edits;
    const { from, to, insertedLength } = replacementSpan(before, edit.insert);
    if (from === to && !insertedLength) return [];
    if (!from && to === before.length && insertedLength === edit.insert.length) return edits;
    return [{ from, to, insert: edit.insert.slice(from, from + insertedLength) }];
}
