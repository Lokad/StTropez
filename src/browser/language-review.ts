import { Store } from "../core/observable.ts";
import { captureViewRequest, isEditorIdle, requireLanguageView } from "./captured-view.ts";
import type { CapturedViewRequest } from "./captured-view.ts";
import type { TextEditor } from "./text-editor.ts";

type DocumentJob = {
    source?: CapturedViewRequest;
    project: { dispose(): void };
    client: { dispose(): void };
};

export function releaseDocumentJob(job: DocumentJob): void {
    job.source?.cancel();
    job.project.dispose();
    job.client.dispose();
}

/** One captured review per controller. Drop the old job before releasing its observable resources. */
export function languageReview<J extends { invalid: boolean }, S>(
    editor: TextEditor,
    name: string,
    idle: S,
    onError: ((error: unknown) => void) | undefined,
    reset: (status: "idle" | "expired" | "disposed", job?: J) => void,
    releaseJob: (job: J) => void
) {
    requireLanguageView(editor);
    const { workspace } = editor;
    const scope = workspace.createNotificationScope(onError);
    const state = new Store(idle, scope);
    const events = new AbortController();
    const active: { job: J | undefined } = { job: undefined };
    const available = () => !events.signal.aborted && isEditorIdle(editor);
    function release() {
        const j = active.job;
        active.job = undefined;
        if (j) releaseJob(j);
        return j;
    }
    function expire(j: J) {
        if (j !== active.job || j.invalid) return;
        j.invalid = true;
        // Observers latch expiry immediately. Release workspace leases after delivery.
        queueMicrotask(() => {
            if (j === active.job) {
                reset("expired", release());
            }
        });
    }
    function cancel() {
        const captured = active.job;
        if (
            scope.deferCancel(() => {
                if (active.job === captured) cancel();
            })
        )
            return;
        if (!events.signal.aborted) {
            reset("idle", release());
        }
    }
    function mount(stop: () => void) {
        function dispose() {
            if (events.signal.aborted || scope.deferCleanup(dispose)) return;
            state.close(name + " controller", () => {
                events.abort();
                const job = release();
                stop();
                reset("disposed", job);
            });
        }
        editor.onEditIntent(() => {
            if (active.job) cancel();
        }, events.signal);
        editor.signal.addEventListener("abort", dispose, { once: true, signal: events.signal });
        return { ...state.observable, cancel, dispose };
    }
    return {
        scope,
        state,
        signal: events.signal,
        active,
        available,
        release,
        expire,
        mount,
        capture: () => captureViewRequest(editor, { available })
    };
}
