import { invalidRange, isPositiveInteger } from "./bounds.ts";

export function validateTabSize(tabSize: number): void {
    if (!isPositiveInteger(tabSize) || tabSize > 256) invalidRange("tab size");
}

export function nextColumn(column: number, unit: number, tabSize: number): number {
    return column + (unit === 9 ? tabSize - (column % tabSize) : 1);
}

export function leadingColumns(
    text: string,
    from: number,
    to: number,
    tabSize: number,
    column = 0,
    tabEnds?: number[]
) {
    let offset = from;
    while (offset < to) {
        const unit = text.charCodeAt(offset);
        if (unit !== 32 && unit !== 9) break;
        column = nextColumn(column, unit, tabSize);
        offset++;
        if (unit === 9) tabEnds?.push(offset, column);
    }
    return { offset, column };
}

export function indentUnits(from: number, to: number, tabSize: number, insertSpaces: boolean) {
    const first = tabSize - (from % tabSize);
    const width = to - from;
    const tabs = insertSpaces || width < first ? 0 : 1 + Math.floor((width - first) / tabSize);
    const spaces = width - (tabs ? first + (tabs - 1) * tabSize : 0);
    return { tabs, spaces };
}

export function indentText({ tabs, spaces }: ReturnType<typeof indentUnits>): string {
    return "\t".repeat(tabs) + " ".repeat(spaces);
}
