import type { TextEdit } from "../core/changes.ts";
import type { LanguageRefusal, LanguageServices } from "./editor-language.ts";
import { onAbort } from "./listen.ts";
import { emptyList } from "../core/empty-list.ts";
import { documentColorMethod, colorPresentationMethod } from "../protocol/lsp-methods.ts";
import { languageReview } from "./language-review.ts";
import { changedDocument, type ChangedDocument } from "./language-command.ts";
import type { Observable } from "../core/observable.ts";
import { viewUnavailable, readOnlyRefusal, done, failed, refused, stale, type Outcome } from "../core/outcome.ts";
import { mapReplacementSelections } from "../core/selections.ts";
import { decodeLspColor } from "../protocol/lsp-features.ts";
import type { LspColor, LspColorPresentation, LspDocumentColor } from "../protocol/lsp-features.ts";
import { describeLspEdit, type LspWorkspaceEditNote } from "../protocol/lsp-workspace-edit.ts";
import { colorClient, type LspColorClient } from "../protocol/lsp-language.ts";
import type { LspDocumentOwner } from "../protocol/lsp-client.ts";
import { asError, isStaleRequest } from "../protocol/wire.ts";
import type { CapturedViewRequest } from "./captured-view.ts";
import { retainDocuments } from "./retained-documents.ts";
import { writableDocument } from "./edit-project.ts";
import { mountColorPicker } from "./color-picker.ts";
import { mountSwatches } from "./document-color-swatches.ts";
import type { TextEditor } from "./text-editor.ts";

export interface DocumentColorChoice extends LspDocumentColor {
    readonly revision: number;
    readonly presentations: (color: LspColor) => Promise<Outcome<readonly ColorPresentationChoice[], "view-unavailable" | "invalid-color">>;
}
export interface ColorPresentationChoice {
    /** Display text for this choice. */
    readonly label: string;
    /** Apply this presentation or request a review of its edits. */
    readonly select: {
        (options: Readonly<{ review: true }>): Outcome<ColorPresentationReview, "read-only">;
        (options?: Readonly<{ review?: false }>): Outcome<readonly ChangedDocument[], "read-only">;
        (options: Readonly<{ review?: boolean }>): Outcome<ColorPresentationReview | readonly ChangedDocument[], "read-only">;
    };
}
export interface ColorPresentationReview {
    /** Color occurrence captured from the working document. */
    readonly reference: DocumentColorChoice;
    /** RGBA value selected for the proposed replacement. */
    readonly proposed: LspColor;
    /** Server presentation whose edits are under review. */
    readonly choice: ColorPresentationChoice;
    /** Text replacements that would apply this presentation. */
    readonly edits: readonly TextEdit[];
    /** Per-document edit details available for review. */
    readonly notes: readonly LspWorkspaceEditNote[];
    /** Indicates whether the captured edits can currently be applied. */
    readonly canApply: boolean;
    /** Apply the reviewed edits if their targets are still current. */
    readonly apply: () => Outcome<readonly ChangedDocument[], "read-only">;
}
export interface DocumentColorSnapshot {
    readonly status: "idle" | "discovering" | "ready" | "previewing" | "presentations" | "review" | "applied" | "expired" | "failed" | "disposed";
    readonly colors: readonly DocumentColorChoice[];
    readonly presentations: readonly ColorPresentationChoice[];
    readonly review: ColorPresentationReview | null;
    readonly message: string;
    readonly changed: boolean;
}
export interface DocumentColorControllerOptions {
    /** Enable the picker and optionally apply the presentation as the color changes. */
    readonly control?: boolean | "apply-on-change";
    /** Show inline swatches or supply a callback for painted colors. */
    readonly paint?: boolean | ((item: LspDocumentColor) => void);
}
export interface DocumentColorController extends Observable<DocumentColorSnapshot> {
    /** Look up the color occurrence at a document offset. */
    readonly colorAt: (offset: number) => LspDocumentColor | undefined;
    /** Open the built-in color control for a current occurrence. */
    readonly openPicker: (mark: LspDocumentColor) => boolean;
    /** Show or hide inline color swatches. */
    readonly setSwatches: (enabled: boolean) => void;
    /** Read document colors for the current editor revision. */
    readonly request: () => Promise<Outcome<readonly DocumentColorChoice[], LanguageRefusal>>;
    /** Close the pending presentation preview. */
    readonly dismissPreview: () => void;
    /** Expire the current operation and release its pending work. */
    readonly cancel: () => void;
    /** Release this handle and its owned resources. */
    readonly dispose: () => void;
}
type Capture = CapturedViewRequest;
type TimedRequest = { timeout?: ReturnType<typeof failed> };
type Preview = TimedRequest & { capture: Capture; reference: DocumentColorChoice; proposed: LspColor; result?: readonly LspColorPresentation[] };
type Job = TimedRequest & { client: LspColorClient; project: ReturnType<typeof retainDocuments>; source: Capture; invalid: boolean; timer?: number;
    reply?: Awaited<ReturnType<LspColorClient["run"]>["result"]>; registration?: number; preview?: Preview };
const idle: DocumentColorSnapshot = Object.freeze({ status: "idle", colors: emptyList, presentations: emptyList, review: null, message: "", changed: false });

function colorChoice(label: string, index: number,
    choose: (choice: ColorPresentationChoice, index: number, review: boolean) => Outcome<ColorPresentationReview | readonly ChangedDocument[], "read-only">): ColorPresentationChoice {
    function select(options: Readonly<{ review: true }>): Outcome<ColorPresentationReview, "read-only">;
    function select(options?: Readonly<{ review?: false }>): Outcome<readonly ChangedDocument[], "read-only">;
    function select(options: Readonly<{ review?: boolean }>): Outcome<ColorPresentationReview | readonly ChangedDocument[], "read-only">;
    function select(options?: Readonly<{ review?: boolean }>) {
        return choose(choice, index, options?.review === true);
    }
    const choice = Object.freeze({ label, select });
    return choice;
}

/** Review one provider color presentation and apply all its edits as one undo command. */
export function mountDocumentColors(editor: TextEditor, owner: LspDocumentOwner, options: DocumentColorControllerOptions & LanguageServices): DocumentColorController {
    const { provider } = owner;
    const { workspace, view } = editor, win = editor.element.ownerDocument.defaultView!;
    const { scope, state, signal, active, available, capture, release, expire, mount } =
        languageReview<Job, DocumentColorSnapshot>(editor, "Document color", idle, options.onError,
            status => publish(status), j => j.preview?.capture.cancel());
    let picker: ReturnType<typeof mountColorPicker> | undefined;
    let swatches: ReturnType<typeof mountSwatches> | undefined;
    function setSwatches(enabled: boolean) {
        scope.assertWritable();
        if (signal.aborted || enabled === !!swatches) return;
        if (enabled) {
            const activate = typeof options.paint === "function" ? options.paint : picker && controller.openPicker;
            swatches = mountSwatches(editor, owner, activate);
        } else {
            picker?.close();
            swatches?.dispose();
            swatches = undefined;
        }
    }
    const writable = () => writableDocument(editor, view.documentId);
    function publish(status: DocumentColorSnapshot["status"], patch: Partial<Omit<DocumentColorSnapshot, "status">> = {}) {
        scope.publish(state, Object.freeze({ ...idle, status, ...patch }));
    }
    function fail(error: unknown, discovery?: boolean) {
        const message = asError(error).message;
        release();
        if (discovery) swatches?.clear();
        publish("failed", { message });
        return failed(error);
    }
    function current(j: Job) {
        return active.job === j && !j.invalid && available() && workspace.ownsDocumentView(view) && (j.reply?.isCurrent() ?? j.source.isCurrent());
    }
    function startTimer(j: Job, call: TimedRequest) {
        win.clearTimeout(j.timer);
        j.timer = win.setTimeout(() => {
            if (active.job === j && !j.invalid && (call === j || j.preview === call)) {
                call.timeout = fail(new Error("Color provider request timed out."), call === j);
            }
        }, 30000);
    }
    function dismissPreview() {
        scope.assertWritable();
        const j = active.job, p = j?.preview;
        if (!j || !p) return;
        delete j.preview; win.clearTimeout(j.timer); p.capture.cancel();
        if (current(j)) publish("ready", { colors: state.get().colors });
        else expire(j);
    }
    function apply(p: Preview, edits: readonly TextEdit[]): Outcome<readonly ChangedDocument[], "read-only"> {
        if (!writable()) return readOnlyRefusal;
        const { document, selectionSet } = p.capture;
        if (!p.capture.commit(() => {
            const result = workspace.edit({ documentId: document.documentId, expectedRevision: document.revision, edits,
                origin: "host", source: "color-presentation", kind: "refactor", view,
                selectionSet: mapReplacementSelections(document.buffer.length, selectionSet, edits) });
            if (result.status === "stale") return false;
            if (result.status === "refused") throw new Error(result.reason);
            return true;
        })) return stale;
        const updated = workspace.document(document.documentId);
        const changed = updated.revision !== document.revision;
        release();
        publish("applied", { changed });
        return done(changed ? Object.freeze([changedDocument(updated)]) : emptyList);
    }
    function choose(choice: ColorPresentationChoice, index: number, review: false, expected: ColorPresentationReview): Outcome<readonly ChangedDocument[], "read-only">;
    function choose(choice: ColorPresentationChoice, index: number, review: boolean): Outcome<ColorPresentationReview | readonly ChangedDocument[], "read-only">;
    function choose(choice: ColorPresentationChoice, index: number, review: boolean,
        expected?: ColorPresentationReview): Outcome<ColorPresentationReview | readonly ChangedDocument[], "read-only"> {
        scope.assertWritable();
        const j = active.job;
        try {
            const p = j?.preview, result = p?.result?.[index];
            const snapshot = state.get();
            if (!j || !p || !result || snapshot.presentations[index] !== choice || !current(j) || !p.capture.isCurrent()) return stale;
            if (expected && snapshot.review !== expected) return stale;
            if (expected?.canApply === false) return readOnlyRefusal;
            if (!review) return apply(p, result.edits);
            if (snapshot.review?.choice === choice) return done(snapshot.review);
            const doc = p.capture.document;
            const notes = Object.freeze(result.edits.map(edit => describeLspEdit(doc, doc.documentId, doc.title, edit)));
            const selected: ColorPresentationReview = Object.freeze({ reference: p.reference, proposed: p.proposed, choice,
                edits: result.edits, notes, canApply: writable(), apply: () => choose(choice, index, false, selected) });
            publish("review", { colors: snapshot.colors, presentations: snapshot.presentations, review: selected });
            return done(selected);
        } catch (error) {
            return j && active.job === j && !j.invalid ? fail(error) : stale;
        }
    }
    async function preview(reference: DocumentColorChoice, index: number, value: LspColor): Promise<Outcome<readonly ColorPresentationChoice[], "view-unavailable" | "invalid-color">> {
        scope.assertWritable();
        const j = active.job, { colors } = state.get();
        if (!j?.reply || colors[index] !== reference) return stale;
        let p: Preview | undefined;
        try {
            if (!current(j)) {
                expire(j);
                return stale;
            }
            let proposed: LspColor;
            try { proposed = decodeLspColor(value); } catch { return refused("invalid-color"); }
            dismissPreview();
            const source = capture();
            if (!source) {
                expire(j);
                return viewUnavailable;
            }
            p = j.preview = { capture: source, reference, proposed };
            onAbort(source.signal, () => {
                queueMicrotask(() => { if (active.job === j && j.preview === p && !j.invalid) dismissPreview(); });
            });
            startTimer(j, p);
            publish("previewing", { colors });
            p.result = await j.reply.presentations(j.reply.items[index]!, proposed, undefined, cancel => {
                if (source.signal.aborted) cancel();
                else onAbort(source.signal, cancel);
                return () => source.signal.removeEventListener("abort", cancel);
            });
            if (j.preview !== p) return stale;
            if (!current(j)) {
                expire(j);
                return stale;
            }
            if (!source.isCurrent()) {
                dismissPreview();
                return stale;
            }
            win.clearTimeout(j.timer);
            const choices = Object.freeze(p.result.map((item, index) => colorChoice(item.label, index, choose)));
            publish("presentations", { colors, presentations: choices });
            return done(choices);
        } catch (error) {
            if (p?.timeout) return p.timeout;
            if (active.job !== j || j.invalid || p && (j.preview !== p || p.capture.signal.aborted)) return stale;
            if (isStaleRequest(error)) {
                dismissPreview();
                return stale;
            }
            return fail(error);
        }
    }
    async function request(): Promise<Outcome<readonly DocumentColorChoice[], LanguageRefusal>> {
        scope.assertWritable();
        if (signal.aborted) return stale;
        const refusal = owner.refusal(documentColorMethod);
        if (refusal) return refusal;
        release();
        let source: Capture | undefined;
        let pending: Job | undefined;
        try {
            source = capture();
            if (!source) {
                publish("expired");
                return viewUnavailable;
            }
            const { document } = source;
            const client = colorClient(owner);
            const j: Job = { source, client, invalid: false,
                project: retainDocuments(workspace, available, () => expire(j)) };
            pending = active.job = j;
            j.project.include(document);
            onAbort(source.signal, () => { if (!j.reply) expire(j); });
            startTimer(j, j);
            publish("discovering");
            const reply = await client.run({ document }).result;
            if (!current(j) || !reply.isCurrent()) {
                expire(j);
                return stale;
            }
            j.reply = reply;
            j.registration = provider.getSnapshot().registrationVersion(colorPresentationMethod);
            source.cancel();
            win.clearTimeout(j.timer);
            const colors = Object.freeze(reply.items.map((raw, index) => {
                const item: DocumentColorChoice = Object.freeze<DocumentColorChoice>({
                    ...raw, revision: document.revision, presentations: color => preview(item, index, color),
                });
                return item;
            }));
            swatches?.accept(document, reply.items);
            publish("ready", { colors });
            return done(colors);
        } catch (error) {
            if (pending?.timeout) return pending.timeout;
            if (!pending) source?.cancel();
            else if (active.job !== pending || pending.invalid || isStaleRequest(error)) {
                expire(pending);
                return stale;
            }
            return fail(error, true);
        }
    }
    const stop = provider.subscribe(() => {
        const j = active.job;
        if (!j?.reply || j.reply.isCurrent()) return;
        const connection = provider.getSnapshot();
        // A pending decoder reports its own error. Disconnects and withdrawn capabilities cancel the request immediately.
        if (!j.preview || j.preview.result || connection.phase !== "ready" || connection.registrationVersion(colorPresentationMethod) !== j.registration) expire(j);
    });
    const controls = mount(() => {
        stop();
        swatches?.dispose();
        swatches = undefined;
    });
    const controller: DocumentColorController = Object.freeze<DocumentColorController>({
        ...controls, request, dismissPreview, setSwatches, colorAt: offset => swatches?.at(offset),
        openPicker(mark) {
            scope.assertWritable();
            if (!picker) return false;
            const choice = state.get().colors.find(item => item === mark);
            if (choice && active.job && current(active.job)) return picker.open(choice);
            return !!swatches?.at(mark.from, item => item === mark) && picker.open(mark);
        },
    });
    try {
        if (options.control && typeof options.paint !== "function") {
            picker = mountColorPicker(editor, controller, capture, signal, options.control === "apply-on-change");
        }
        setSwatches(!!(options.paint ?? picker));
        return controller;
    } catch (error) { controls.dispose(); throw error; }
}
