import type { TextBuffer } from "./text-buffer.ts";

/** Find and rename seed a symbol name, including $. Both ends are inclusive at a caret. */
export function identifierAt(buffer: Pick<TextBuffer, "length" | "slice">, offset: number, limit: number) {
    const from = Math.max(0, offset - limit - 2);
    const text = buffer.slice(from, Math.min(buffer.length, offset + limit + 2));
    for (const match of text.matchAll(/[$\p{ID_Continue}\u200c\u200d]+/gu)) {
        const start = from + match.index;
        if (start > offset) break;
        if (offset <= start + match[0].length) return match[0].length <= limit ? match[0] : undefined;
    }
}
