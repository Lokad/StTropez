import type { FindSnapshot } from "./find.ts";
import type { DiffRange } from "../core/diff.ts";
import type { TextComparisonSnapshot } from "./comparison.ts";
import type { CompletionSnapshot } from "./completion-controller.ts";
import { findStatus, resultPosition } from "./find-status.ts";

const defaults = Object.freeze({
    text: (label: string) => label,
    findStatus,
    reviewChanges: (count: number) => `Review ${count} ${count === 1 ? "change" : "changes"}.`,
    readOnlyFile: (file: string) => file + " is read-only.",
    resultPosition,
    resultPage: (first: number, last: number, total: number) => `${first}–${last} of ${total}`,
    location: (file: string, line: number, column: number) => `${file} · ${line}:${column}`,
    truncated: (prefix: string, units: number) => `${prefix}… (${units} UTF-16 units)`,
    completionStatus(state: CompletionSnapshot, filterManual: boolean) {
        return resultPosition(state.choiceIndex + 1, state.choices.length)
            + (state.completionIncomplete ? " · partial list" : "")
            + (state.omittedCompletions.length ? " · " + state.omittedCompletions.length + " unsupported" : "")
            + (filterManual ? " · type to filter" : "");
    },
    omittedCompletions: (state: CompletionSnapshot) =>
        state.omittedCompletions.map(item => item.label + ": " + item.reason).join("\n"),
});

export interface ControlStrings {
    readonly text?: (label: string) => string;
    readonly findStatus?: (state: FindSnapshot) => string;
    readonly reviewChanges?: (count: number) => string;
    readonly readOnlyFile?: (file: string) => string;
    readonly resultPosition?: (current: number, total: number) => string;
    readonly resultPage?: (first: number, last: number, total: number) => string;
    readonly location?: (file: string, line: number, column: number) => string;
    readonly truncated?: (prefix: string, units: number) => string;
    readonly completionStatus?: (state: CompletionSnapshot, filterManual: boolean) => string;
    readonly omittedCompletions?: (state: CompletionSnapshot) => string;
    readonly commandLabel?: (id: string, fallback: string) => string | undefined;
    readonly heading?: (side: "baseline" | "working", state: TextComparisonSnapshot) => string | undefined;
    readonly excerpt?: (side: "baseline" | "working", range: DiffRange, visibleText: string) => string | undefined;
    readonly statusText?: (state: TextComparisonSnapshot) => string | undefined;
    readonly restoreHint?: (state: TextComparisonSnapshot) => string | undefined;
}

export interface ResolvedControlStrings extends ControlStrings {
    readonly text: (label: string) => string;
    readonly findStatus: (state: FindSnapshot) => string;
    readonly reviewChanges: (count: number) => string;
    readonly readOnlyFile: (file: string) => string;
    readonly resultPosition: (current: number, total: number) => string;
    readonly resultPage: (first: number, last: number, total: number) => string;
    readonly location: (file: string, line: number, column: number) => string;
    readonly truncated: (prefix: string, units: number) => string;
    readonly completionStatus: (state: CompletionSnapshot, filterManual: boolean) => string;
    readonly omittedCompletions: (state: CompletionSnapshot) => string;
}

export function resolveControlStrings(strings?: ControlStrings): ResolvedControlStrings {
    return strings ? Object.freeze({ ...defaults, ...strings }) : defaults;
}
