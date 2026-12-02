import { clamp } from "../core/bounds.ts";
import { partitionPoint } from "../core/bound-search.ts";
import type { Affinity } from "../core/positions.ts";

export const shortRowUnits = 512;

export function cellRow(
    from: number,
    text: string,
    uniform: boolean,
    tabSize: number,
    width: number,
    padding: number,
    characterCells: (letter: string) => number
) {
    let stops: number[] | undefined;
    let offsets: number[] | undefined;
    if (!uniform) {
        if (
            !tabSize ||
            /[^\t -~\p{Script=Latin}\p{Script=Han}\p{Punctuation}\p{Currency_Symbol}\p{Math_Symbol}\p{Extended_Pictographic}°²µ]/u.test(
                text
            )
        )
            return;
        stops = [0];
        if (/[\ud800-\udbff]/.test(text)) offsets = [0];
        const tab = tabSize * characterCells(" ");
        let cell = 0,
            units = 0;
        for (const letter of text) {
            cell = letter === "\t" ? (Math.floor(cell / tab + 1e-8) + 1) * tab : cell + characterCells(letter);
            stops.push(cell);
            units += letter.length;
            offsets?.push(units);
        }
    }
    const last = stops ? stops.length - 1 : text.length;
    return {
        end: padding + (stops?.[last] ?? last) * width,
        column(offset: number) {
            const units = clamp(offset - from, 0, text.length);
            const index = offsets ? partitionPoint(offsets.length, (i) => offsets![i]! < units) : units;
            return padding + (stops?.[index] ?? index) * width;
        },
        nearest(column: number) {
            const cell = (column - padding) / width;
            // An exact half advance reaches the following caret, including at a tab.
            const index = stops
                ? partitionPoint(last, (i) => (stops![i]! + stops![i + 1]!) / 2 <= cell + 1e-8)
                : clamp(Math.floor(cell + 0.5 + 1e-8), 0, last);
            const affinity: Affinity =
                index > 0 && (index === last || (stops?.[index] ?? index) > cell) ? "before" : "after";
            return { offset: from + (offsets?.[index] ?? index), affinity };
        }
    };
}
