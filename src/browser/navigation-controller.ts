import type { LspDocumentSnapshot } from "../protocol/lsp-session.ts";
import type { LanguageRefusal, LanguageServices } from "./editor-language.ts";
import { mountLocationChooser } from "./location-chooser.ts";
import { onAbort } from "./listen.ts";
import { Store } from "../core/observable.ts";
import type { Observable } from "../core/observable.ts";
import { viewUnavailable, done, failed, stale, type Outcome } from "../core/outcome.ts";
import type { DocumentId } from "../core/workspace.ts";
import {
    navigationClient,
    type LspNavigationClient,
    type LspNavigationResult,
    type LspDefinitionPreview
} from "../protocol/lsp-navigation.ts";
import type { LspLocation } from "../protocol/lsp-features.ts";
import type { LspDocumentOwner } from "../protocol/lsp-client.ts";
import { isStaleRequest } from "../protocol/wire.ts";
import { isEditorIdle, captureViewRequest } from "./captured-view.ts";
import { observeProjectDocument } from "./retained-documents.ts";
import { bindDefinitionPointer } from "./definition-pointer.ts";
import type { DefinitionHit } from "./definition-pointer.ts";
import type { NavigationHistory } from "./navigation-history.ts";
import type { TextEditor } from "./text-editor.ts";

export interface NavigationDestination extends Omit<LspLocation, "target"> {
    /** Document snapshot that supplies the destination’s offsets. */
    readonly document: LspDocumentSnapshot & Readonly<{ documentId: DocumentId }>;
}
export interface NavigationChoice extends NavigationDestination {
    /** Zero-based index in the captured result list. */
    readonly index: number;
    /** Present the captured destination only while the result is current. */
    readonly open: (present: (destination: NavigationDestination) => void) => boolean;
}
export interface NavigationResult {
    /** Number of items in the captured result. */
    readonly count: number;
    /** Read a destination by zero-based result index. */
    readonly locationAt: (index: number) => NavigationChoice | undefined;
}
export type NavigationKind = "definition" | "references";
/** A mounted destination, a jump presented by the host, or an unavailable pane. */
export type NavigationPresentation = TextEditor | "presented" | undefined;
export interface NavigationRequest {
    readonly kind?: NavigationKind;
    readonly offset?: number;
    readonly includeDeclaration?: boolean;
}
export interface NavigationPointerLink {
    /** Inclusive start in UTF-16 document offsets. */
    readonly from: number;
    /** Exclusive end in UTF-16 document offsets. */
    readonly to: number;
    /** Follow this captured pointer target. */
    readonly open: () => void;
}
export type NavigationControllerOptions = Readonly<{
    /** A document link at this UTF-16 offset takes precedence over a symbol under the pointer. */
    linkAt?: (offset: number) => NavigationPointerLink | undefined;
}> &
    (
        | Readonly<{
              /** Show the built-in chooser. Enabled by default. */
              control?: true;
              /** Return a pane to reveal in, or "presented" when the host handles the jump itself. */
              openDocument?: (
                  target: NavigationDestination
              ) => NavigationPresentation | Promise<NavigationPresentation>;
              /** Capture the issuing position for Back before looking up the destination. */
              history?: Pick<NavigationHistory, "capture">;
          }>
        | Readonly<{ control: false; openDocument?: never; history?: never }>
    );
export interface NavigationSnapshot {
    readonly status: "idle" | "pending" | "ready" | "empty" | "expired" | "failed" | "disposed";
    readonly result: NavigationResult | null;
}
export interface NavigationController extends Observable<NavigationSnapshot> {
    /** Look up a definition or references from the issuing view. */
    readonly request: (options?: NavigationRequest) => Promise<Outcome<NavigationResult, LanguageRefusal>>;
    /** Dismiss the destinations and cancel the lookup. */
    readonly cancel: () => void;
    readonly dispose: () => void;
}
const idle: NavigationSnapshot = Object.freeze({ status: "idle", result: null });

function navigationResult(reply: LspNavigationResult, canOpen: () => boolean): NavigationResult {
    const count = reply.locations.length;
    function locationAt(index: number): NavigationChoice | undefined {
        if (!Number.isSafeInteger(index)) return;
        const location = reply.locations[index];
        if (!location) return;
        const { target, from, to, originRange, targetRange } = location;
        const destination = Object.freeze({
            document: target.document as NavigationDestination["document"],
            from,
            to,
            originRange,
            targetRange
        });
        return Object.freeze({
            ...destination,
            index,
            open(present: (at: NavigationDestination) => void) {
                if (!canOpen()) return false;
                present(destination);
                return true;
            }
        });
    }
    return Object.freeze({ count, locationAt });
}

/** A passive definition lookup can paint a link. Only an explicit request resolves its target URIs. */
export function mountNavigation(
    editor: TextEditor,
    owner: LspDocumentOwner,
    options: NavigationControllerOptions & LanguageServices
): NavigationController {
    const { workspace, view } = editor;
    const notifications = workspace.createNotificationScope(options.onError),
        state = new Store(idle, notifications);
    const events = new AbortController();
    const available = () => !events.signal.aborted && isEditorIdle(editor);
    const capture = () => captureViewRequest(editor, { available });
    type Source = NonNullable<ReturnType<typeof capture>>;
    type Hover = {
        hit: DefinitionHit;
        client: LspNavigationClient;
        source: Source;
        reply?: Promise<LspDefinitionPreview>;
        result?: LspDefinitionPreview;
    };
    type Request = {
        client: LspNavigationClient;
        source?: Source;
        stops: (() => void)[];
        expired: boolean;
        reply?: LspNavigationResult;
    };
    let hover: Hover | undefined, activation: Hover | undefined, explicit: Request | undefined;
    let markedLink: { hit: DefinitionHit; source: Source } | undefined;
    const publish = (status: NavigationSnapshot["status"], result: NavigationResult | null = null) =>
        notifications.publish(state, Object.freeze({ status, result }));
    const release = (job?: Hover, reuse?: LspNavigationClient) => {
        job?.source.cancel();
        if (job && job.client !== reuse) job.client.dispose();
    };
    const leave = (reuse?: LspNavigationClient) => {
        if (!hover && !markedLink) return;
        const old = hover,
            link = markedLink;
        hover = undefined;
        markedLink = undefined;
        layer.clear();
        release(old, reuse);
        link?.source.cancel();
    };
    const clearExplicit = (reuse?: LspNavigationClient) => {
        const job = explicit;
        explicit = undefined;
        if (!job) return;
        for (const stop of job.stops.splice(0)) stop();
        job.source?.cancel();
        delete job.source;
        delete job.reply;
        if (job.client !== reuse) job.client.dispose();
    };
    const expire = (job: Request) => {
        if (explicit !== job || job.expired) return;
        job.expired = true;
        // A document observer cannot release the request's resource leases during delivery.
        queueMicrotask(() => {
            if (explicit === job) {
                clearExplicit();
                publish("expired");
            }
        });
    };
    const cancel = () => {
        const captured = explicit,
            pointer = hover,
            link = markedLink;
        if (
            events.signal.aborted ||
            notifications.deferCancel(() => {
                if (captured === explicit && pointer === hover && link === markedLink) cancel();
            })
        )
            return;
        leave();
        clearExplicit();
        publish("idle");
    };
    const project = (source: Source) => options.documents?.() ?? [source.document];
    const inside = (offset: number, range: Readonly<{ from: number; to: number }>) =>
        offset >= range.from && offset < range.to;
    const matches = (job: Hover | undefined, hit: DefinitionHit) =>
        job &&
        job.hit.revision === hit.revision &&
        job.source.isCurrent() &&
        inside(hit.offset, job.result?.originRange ?? job.hit) &&
        (!job.result || job.result.isCurrent());
    function inspect(hit: DefinitionHit) {
        if (hit.open) {
            if (
                markedLink?.hit.revision === hit.revision &&
                markedLink.hit.from === hit.from &&
                markedLink.hit.to === hit.to &&
                markedLink.source.isCurrent()
            )
                return;
            leave();
            const source = capture();
            if (!source) return;
            markedLink = { hit, source };
            onAbort(source.signal, () => {
                if (markedLink?.source === source) leave();
            });
            layer.set(hit.revision, [{ from: hit.from, to: hit.to, className: "st-definition-link" }]);
            return;
        }
        if (matches(hover, hit)) return;
        const source = capture();
        if (!source || source.document.revision !== hit.revision) {
            leave();
            source?.cancel();
            return;
        }
        let client = hover?.client;
        leave(client);
        try {
            client ??= navigationClient(owner);
            const job: Hover = { hit, client, source };
            hover = job;
            onAbort(source.signal, () => {
                if (hover === job) leave();
            });
            const documents = project(source);
            if (hover !== job) return;
            if (hover !== job || !source.isCurrent()) return;
            job.reply = client.prepareDefinition({
                document: source.document,
                project: documents,
                offset: hit.offset
            }).result;
            void job.reply
                .then((result) => {
                    if (hover !== job || !source.isCurrent() || !result.isCurrent()) return;
                    job.result = result;
                    if (!result.hasTargets) return;
                    const { from, to } = result.originRange ?? hit;
                    if (from < to) layer.set(hit.revision, [{ from, to, className: "st-definition-link" }]);
                })
                .catch(() => {
                    if (hover === job) leave();
                });
        } catch {
            if (hover?.source === source) leave();
            else source.cancel();
        }
    }
    async function request({
        kind = "definition",
        offset = view.getSnapshot().selection.head,
        includeDeclaration = true
    }: NavigationRequest = {}): Promise<Outcome<NavigationResult, LanguageRefusal>> {
        if (events.signal.aborted) return stale;
        notifications.assertWritable();
        const refusal = owner.refusal(`textDocument/${kind}`);
        if (refusal) return refusal;
        const prepared =
            kind === "definition" && activation && inside(offset, activation.result?.originRange ?? activation.hit)
                ? activation
                : undefined;
        if (prepared) activation = undefined;
        let source: Source | undefined;
        let client: LspNavigationClient;
        try {
            source = prepared?.source ?? capture();
            if (!source || !source.isCurrent()) {
                source?.cancel();
                leave();
                clearExplicit();
                release(prepared);
                publish("expired");
                return prepared ? stale : viewUnavailable;
            }
            client = prepared?.client ?? explicit?.client ?? hover?.client ?? navigationClient(owner);
        } catch (error) {
            source?.cancel();
            leave();
            clearExplicit();
            release(prepared);
            publish("failed");
            return failed(error);
        }
        leave(client);
        clearExplicit(client);
        const job: Request = { client, source, stops: [], expired: false };
        explicit = job;
        const abort = () => {
            if (job.source) expire(job);
        };
        onAbort(source.signal, abort);
        job.stops.push(() => source.signal.removeEventListener("abort", abort));
        try {
            const documents = project(source);
            if (explicit !== job) return stale;

            for (const doc of documents) {
                observeProjectDocument(
                    workspace,
                    () => doc,
                    () => expire(job),
                    job.stops
                );
            }
            if (job.expired) return stale;
            publish("pending");
            const query = () =>
                client.run({ document: source.document, project: documents, offset, kind, includeDeclaration }).result;
            let reply: LspNavigationResult;
            if (prepared?.reply) {
                const preview = await prepared.reply;
                if (!source.isCurrent() || !preview.isCurrent()) {
                    expire(job);
                    return stale;
                }
                reply =
                    preview.originRange && !inside(offset, preview.originRange) && offset !== prepared.hit.offset
                        ? await query()
                        : await preview.resolve();
            } else reply = await query();
            if (explicit !== job || job.expired || !source.isCurrent() || !reply.isCurrent()) {
                expire(job);
                return stale;
            }
            if (!options.control) {
                delete job.source;
                source.cancel();
            }
            job.reply = reply;
            const result = navigationResult(reply, () => {
                notifications.assertWritable();
                return (
                    explicit === job &&
                    !job.expired &&
                    available() &&
                    workspace.ownsDocumentView(view) &&
                    (!job.source || job.source.isCurrent()) &&
                    reply.isCurrent()
                );
            });
            publish(result.count ? "ready" : "empty", result);
            return done(result);
        } catch (error) {
            try {
                if (explicit !== job || job.expired || isStaleRequest(error) || !source.isCurrent()) {
                    expire(job);
                    return stale;
                }
            } catch (captureError) {
                error = captureError;
            }
            clearExplicit();
            publish("failed");
            return failed(error);
        }
    }
    const stop = owner.provider.subscribe(() => {
        const job = hover,
            request = explicit;
        if (job?.result && !job.result.isCurrent())
            queueMicrotask(() => {
                if (hover === job) leave();
            });
        if (request?.reply && !request.reply.isCurrent()) expire(request);
    });
    const layer = editor.decorations.add({ order: 110, minimap: false });
    bindDefinitionPointer(
        editor,
        inspect,
        leave,
        (hit) => {
            if (hit.open) {
                const current = markedLink?.source.isCurrent();
                leave();
                if (current) hit.open();
                return;
            }
            if (!matches(hover, hit)) inspect(hit);
            if (!hover) return;
            activation = hover;
            hover = undefined;
            layer.clear();
            try {
                void controller.request({ kind: "definition", offset: hit.offset }).catch(() => {});
            } finally {
                const unused = activation;
                activation = undefined;
                release(unused);
            }
        },
        events.signal,
        options.linkAt
    );
    editor.onEditIntent((kind) => {
        if (kind === "compositionstart") cancel();
        else if (markedLink) leave();
    }, events.signal);
    function dispose() {
        if (events.signal.aborted || notifications.deferCleanup(dispose)) return;
        state.close("Navigation controller", () => {
            chooser?.dispose();
            events.abort();
            stop();
            leave();
            clearExplicit();
            layer.dispose();
            publish("disposed");
        });
    }
    const plain = { request, cancel, dispose, ...state.observable };
    let chooser: ReturnType<typeof mountLocationChooser> | undefined;
    try {
        if (options.control)
            chooser = mountLocationChooser(editor, plain, options, (kind) => owner.refusal(`textDocument/${kind}`));
    } catch (error) {
        dispose();
        throw error;
    }
    const controller = Object.freeze(chooser ? { ...plain, request: chooser.request, cancel: chooser.cancel } : plain);
    return controller;
}
