import type { LanguageRefusal, LanguageServices } from "./editor-language.ts";
import { onAbort } from "./listen.ts";
import { emptyList } from "../core/empty-list.ts";
import { documentLinkMethod } from "../protocol/lsp-methods.ts";
import { languageReview } from "./language-review.ts";
import type { Observable } from "../core/observable.ts";
import { viewUnavailable, done, failed, refused, stale, type Outcome } from "../core/outcome.ts";
import type { LspDocumentLink } from "../protocol/lsp-features.ts";
import type { LspDocumentOwner } from "../protocol/lsp-client.ts";
import { documentRangeWatch } from "./document-range-watch.ts";
import { linkClient, type LspLinkClient } from "../protocol/lsp-language.ts";
import type { LspWorkspace } from "../protocol/lsp-workspace.ts";
import { asError, isStaleRequest } from "../protocol/wire.ts";
import type { CapturedViewRequest } from "./captured-view.ts";
import { retainDocuments } from "./retained-documents.ts";
import type { TextEditor } from "./text-editor.ts";

export interface DocumentLinkChoice {
    /** Inclusive start in UTF-16 document offsets. */
    readonly from: number;
    /** Exclusive end in UTF-16 document offsets. */
    readonly to: number;
    /** Text the server supplied for the link tooltip. */
    readonly tooltip: string;
    /** Resolved target URI when one is already available. */
    readonly target: string | null;
    /** Indicates whether the provider can resolve a missing link target. */
    readonly canResolve: boolean;
    /** Resolve the target if needed and pass the current URI to the host. */
    readonly open: (present: (uri: string) => void) => Promise<Outcome<string, "view-unavailable" | "resolving" | "no-target">>;
}
export interface DocumentLinkSnapshot {
    readonly status: "idle" | "pending" | "ready" | "resolving" | "expired" | "failed" | "disposed";
    readonly links: readonly DocumentLinkChoice[];
    readonly message: string;
}
export interface DocumentLinkControllerOptions {
    /** Decorate document links in the editor. */
    readonly paint?: boolean;
}
export interface DocumentLinkController extends Observable<DocumentLinkSnapshot> {
    /** Ask the provider for links in the current document. */
    readonly request: () => Promise<Outcome<readonly DocumentLinkChoice[], LanguageRefusal>>;
    /** Expire the current operation and release its pending work. */
    readonly cancel: () => void;
    /** Release this handle and its owned resources. */
    readonly dispose: () => void;
    /** Show or hide decorations for document links. */
    readonly setPaint: (enabled: boolean) => void;
    /** Read the link covering the document offset. */
    readonly linkAt: (offset: number) => DocumentLinkChoice | undefined;
}
type Watched = { item: LspDocumentLink; isCurrent(): boolean };
type Job = {
    watched?: Watched | undefined;
    client: LspLinkClient; project: ReturnType<typeof retainDocuments>; source?: CapturedViewRequest;
    reply?: Awaited<ReturnType<LspLinkClient["run"]>["result"]>; connection?: ReturnType<LspWorkspace["getSnapshot"]>;
    invalid: boolean; timer?: number; failure?: ReturnType<typeof failed>;
};
const idle: DocumentLinkSnapshot = Object.freeze({ status: "idle", links: emptyList, message: "" });

const watchLinks = documentRangeWatch<LspDocumentLink>(documentLinkMethod, linkClient,
    ({ from, to }) => ({ from, to, className: "st-document-link" }), { order: 30 });

/** Discover links for one editor. Only a current user action hands an opaque target to the host. */
export function mountDocumentLinks(editor: TextEditor, owner: LspDocumentOwner, options: DocumentLinkControllerOptions & LanguageServices): DocumentLinkController {
    const { provider } = owner;
    const { workspace, view } = editor, win = editor.element.ownerDocument.defaultView!;
    const { scope, state, signal, active, available, capture, release, expire, mount } =
        languageReview<Job, DocumentLinkSnapshot>(editor, "Document link", idle, options.onError,
            status => publish(status));
    function publish(status: DocumentLinkSnapshot["status"], links: readonly DocumentLinkChoice[] = emptyList, message = "") {
        scope.publish(state, Object.freeze({ status, links, message }));
    }
    function captureCurrent(j: Job) {
        return active.job === j && !j.invalid && workspace.ownsDocumentView(view) && available()
            && (!j.watched || j.watched.isCurrent()) && (!j.source || j.source.isCurrent());
    }
    function current(j: Job) { return captureCurrent(j) && (!j.reply || j.reply.isCurrent()); }
    function providerChanged(j: Job) {
        const connection = provider.getSnapshot();
        return j.connection && (connection.phase !== "ready" || connection.epoch !== j.connection.epoch
            || connection.registrationVersion(documentLinkMethod) !== j.connection.registrationVersion(documentLinkMethod));
    }
    function fail(j: Job | undefined, error: unknown): Outcome<never> {
        if (j?.failure) return j.failure;
        if (j) {
            try {
                if (isStaleRequest(error) || !captureCurrent(j) || providerChanged(j)) {
                    expire(j);
                    return stale;
                }
            } catch (captureError) { error = captureError; }
        }
        const failure = failed(error);
        if (j) {
            j.failure = failure;
            release();
        }
        publish("failed", emptyList, asError(error, "Document link request failed.").message);
        return failure;
    }
    function bindCapture(j: Job, source: NonNullable<Job["source"]>) {
        j.source = source;
        onAbort(source.signal, () => { if (j.source === source) expire(j); });
        j.timer = win.setTimeout(() => fail(j, new Error("Document link request timed out.")), 30000);
    }
    function finishCapture(j: Job) {
        win.clearTimeout(j.timer);
        const source = j.source; delete j.source; source?.cancel();
    }
    function start(watched?: Watched) {
        release();
        const source = capture();
        if (!source) {
            publish("expired");
            return viewUnavailable;
        }
        let pending: Job | undefined;
        try {
            const client = linkClient(owner, watched);
            const j: Job = { client, watched, invalid: false,
                project: retainDocuments(workspace, available, () => expire(j)) };
            pending = active.job = j;
            bindCapture(j, source);
            j.project.capture(source.document, options.documents?.());
            return j;
        } catch (error) {
            if (!pending) source.cancel();
            return fail(pending, error);
        }
    }
    function choice(item: LspDocumentLink, index: number, watched?: Watched): DocumentLinkChoice {
        const result: DocumentLinkChoice = Object.freeze<DocumentLinkChoice>({ from: item.from, to: item.to, target: item.target,
            tooltip: item.tooltip, canResolve: item.target === null && !!item.resolve,
            open: present => open(result, index, present, watched) });
        return result;
    }
    async function open(selected: DocumentLinkChoice, index: number, present: (uri: string) => void,
        watched?: Watched): Promise<Outcome<string, "view-unavailable" | "resolving" | "no-target">> {
        scope.assertWritable();
        const beforeJob = active.job;
        let j: Job | undefined;
        const before = state.get();
        let target = selected.target;
        try {
            if (watched) {
                if (!watched.isCurrent()) return stale;
                if (beforeJob?.watched === watched && before.status === "resolving") return refused("resolving");
                const job = start(watched);
                if ("status" in job) return job;
                j = job;
                j.connection = provider.getSnapshot();
            } else {
                j = beforeJob;
                if (!j?.reply || before.links[index] !== selected) return stale;
                if (before.status === "resolving") return refused("resolving");
            }
            if (!current(j)) { expire(j); return stale; }
            if (target === null && selected.canResolve) {
                const source = j.source ?? capture();
                if (!source) return viewUnavailable;
                if (!j.source) bindCapture(j, source);
                publish("resolving", watched ? emptyList : before.links);
                const resolved = watched ? (await j.client.run({ document: source.document }).result).items[0]!
                    : await j.reply!.resolve(j.reply!.items[index]!);
                if (!current(j)) { expire(j); return stale; }
                finishCapture(j);
                if (!watched) {
                    const links = before.links.slice();
                    links[index] = choice(resolved, index);
                    publish("ready", Object.freeze(links));
                    if (!current(j)) return stale;
                }
                target = resolved.target;
            }
            if (watched) {
                release();
                publish("idle");
            }
        } catch (error) { return fail(j, error); }
        if (target === null) return refused("no-target");
        try { present(target); } catch (error) { return failed(error); }
        return done(target);
    }
    async function request(): Promise<Outcome<readonly DocumentLinkChoice[], LanguageRefusal>> {
        scope.assertWritable();
        if (signal.aborted) return stale;
        const refusal = owner.refusal(documentLinkMethod);
        if (refusal) return refusal;
        let pending: Job | undefined;
        try {
            const j = start();
            if ("status" in j) return j;
            pending = j;
            publish("pending");
            j.reply = await j.client.run({ document: j.source!.document }).result;
            if (!current(j)) { expire(j); return stale; }
            j.connection = provider.getSnapshot();
            finishCapture(j);
            const links = Object.freeze(j.reply.items.map((item, index) => choice(item, index)));
            publish("ready", links);
            return done(links);
        } catch (error) {
            return fail(pending, error);
        }
    }
    const stop = provider.subscribe(() => {
        const j = active.job;
        // A malformed resolve reply invalidates the protocol result before its rejection reaches open().
        if (!j) return;
        if (j.watched ? providerChanged(j) : j.reply && !j.reply.isCurrent() && (!j.source || providerChanged(j))) expire(j);
    });
    let paint: ReturnType<typeof watchLinks> | undefined;
    let choices = new WeakMap<LspDocumentLink, DocumentLinkChoice>();
    const controls = mount(() => {
        stop();
        paint?.dispose();
        paint = undefined;
    });
    function setPaint(enabled: boolean) {
        scope.assertWritable();
        if (signal.aborted || enabled === !!paint) return;
        if (enabled) paint = watchLinks(editor, owner);
        else {
            if (active.job?.watched) expire(active.job);
            paint?.dispose();
            paint = undefined;
            choices = new WeakMap();
        }
    }
    try { setPaint(!!options.paint); } catch (error) { controls.dispose(); throw error; }
    function linkAt(offset: number) {
        if (!Number.isSafeInteger(offset)) return;
        const snapshot = state.get();
        if (active.job?.reply && snapshot.status === "ready" && current(active.job)) {
            const choice = snapshot.links.find(link => link.from <= offset && offset < link.to);
            if (choice) return choice;
        }
        const mounted = paint;
        const item = mounted?.at(offset);
        if (mounted && item) {
            let found = choices.get(item);
            if (!found) {
                found = choice(item, 0, { item, isCurrent: () => paint === mounted && mounted.at(offset) === item });
                choices.set(item, found);
            }
            return found;
        }
    }
    return Object.freeze({ ...controls, request, linkAt, setPaint });
}
