import type { Outcome } from "../../src/index.ts";

/** Fixture setup requires every requested provider change to succeed. */
export async function requireDone<T>(reply: Promise<Outcome<T, string>>): Promise<T> {
    const result = await reply;
    if (result.status === "done") return result.value;
    if (result.status === "failed") throw result.error;
    throw new Error(result.status === "refused" ? result.reason : result.status);
}
