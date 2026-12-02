import { createTextDiff as realDiff } from "../../../src/core/diff.ts";

type Diff = ReturnType<typeof realDiff>;
export const diffStep: { next?: Diff["next"] | undefined } = {};
export function createTextDiff(...inputs: Parameters<typeof realDiff>): Diff {
    const diff = realDiff(...inputs);
    return { ...diff, next: (budget) => (diffStep.next ? diffStep.next(budget) : diff.next(budget)) };
}
