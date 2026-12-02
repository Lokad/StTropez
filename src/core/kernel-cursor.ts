export type KernelStatus = "running" | "ready" | "failed" | "disposed";
export interface KernelCursor<P> {
    /** Advance until the first cooperative checkpoint after the work budget is spent. */
    readonly next: (workBudget?: number) => P;
    /** Read the last published progress without advancing the computation. */
    readonly snapshot: () => P;
    readonly dispose: () => void;
}

/** Work is counted between cooperative checkpoints, which may overshoot the requested budget. */
export function validateWorkBudget(budget: number, label: string): void {
    if (!Number.isSafeInteger(budget) || budget < 256)
        throw new RangeError(`${label} budget must be an integer of at least 256 units.`);
}

/** Shared synchronous driver; kernels charge work and must not yield during cleanup. The host schedules calls. */
export function kernelCursor<R, P>(
    iterator: Generator<void, R | null> | null,
    work: () => number,
    progress: (status: KernelStatus, result: R | null, failure: string | null) => P,
    label: string,
    defaultBudget = 4096
): KernelCursor<P> {
    let active: Generator<void, R | null> | null = iterator,
        result: R | null = null;
    let status: KernelStatus = active ? "running" : "disposed",
        failure: string | null = null,
        busy = false;
    iterator = null;
    const snapshot = () => progress(status, result, failure);
    const close = () => {
        const pending = active;
        active = null;
        pending?.return(null);
    };
    return Object.freeze({
        snapshot,
        next: (workBudget = defaultBudget) => {
            if (busy) throw new Error(`${label} cursor is busy.`);
            validateWorkBudget(workBudget, label);
            busy = true;
            try {
                const start = active ? work() : 0;
                while (active && work() - start < workBudget) {
                    const step = active.next();
                    if (step.done) {
                        result = step.value;
                        status = result !== null ? "ready" : "disposed";
                        active = null;
                    }
                }
                return snapshot();
            } catch (error) {
                result = null;
                status = "failed";
                failure = error instanceof Error ? error.message : `${label} failed.`;
                try {
                    close();
                } catch {
                    /* Preserve the original failure after releasing the iterator. */
                }
                throw error;
            } finally {
                busy = false;
            }
        },
        dispose: () => {
            if (busy) throw new Error(`${label} cursor is busy.`);
            busy = true;
            result = null;
            failure = null;
            status = "disposed";
            try {
                close();
            } finally {
                busy = false;
            }
        }
    });
}
