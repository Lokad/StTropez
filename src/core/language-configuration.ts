import { validateTabSize } from "./indentation.ts";
import { invalidRange } from "./bounds.ts";
import type { TextBuffer } from "./text-buffer.ts";

export interface EditingPair {
    readonly open: string;
    readonly close: string;
}
export interface LanguageEditContext {
    readonly buffer: TextBuffer;
    readonly from: number;
    readonly to: number;
}
export interface PairingContext extends LanguageEditContext {
    readonly pair: EditingPair;
    readonly operation: "open" | "close" | "surround";
}
export interface EnterIndent {
    readonly indent: -1 | 0 | 1;
    readonly split?: boolean;
}
/** Callbacks inspect this exact immutable buffer; language analysis and its cost belong to the host. */
export interface EditingRules {
    readonly tabSize?: number;
    readonly insertSpaces?: boolean;
    readonly lineComment?: string;
    readonly blockComment?: EditingPair;
    readonly pairs?: readonly EditingPair[];
    readonly allowPair?: (context: PairingContext) => boolean;
    readonly enter?: "keep" | ((context: LanguageEditContext) => EnterIndent);
}
export type ResolvedLanguageConfiguration = EditingRules &
    Readonly<{ tabSize: number; insertSpaces: boolean; pairs: readonly EditingPair[] }>;
const defaultPairs: readonly EditingPair[] = [
    { open: "(", close: ")" },
    { open: "[", close: "]" },
    { open: "{", close: "}" }
];

export function resolveLanguageConfiguration(value: EditingRules = {}): ResolvedLanguageConfiguration {
    const tabSize = value.tabSize ?? 4;
    validateTabSize(tabSize);
    const pair = (value: EditingPair, single: boolean): EditingPair => {
        if (
            !value.open ||
            !value.close ||
            /[\r\n]/.test(value.open + value.close) ||
            (single && (value.open.length !== 1 || value.close.length !== 1))
        )
            invalidRange("editing delimiter");
        return Object.freeze({ open: value.open, close: value.close });
    };
    if (value.lineComment !== undefined && (!value.lineComment || /[\r\n]/.test(value.lineComment)))
        invalidRange("line comment delimiter");
    const pairs = Object.freeze((value.pairs ?? defaultPairs).map((value) => pair(value, true)));
    if (new Set(pairs.map((pair) => pair.open)).size !== pairs.length) invalidRange("opening delimiter");
    return Object.freeze({
        ...value,
        tabSize,
        insertSpaces: value.insertSpaces ?? true,
        pairs,
        ...(value.blockComment ? { blockComment: pair(value.blockComment, false) } : {})
    });
}
