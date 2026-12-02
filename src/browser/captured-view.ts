import { throwDisposed } from "../core/bounds.ts";
import type {
    DocumentSnapshot,
    DocumentView,
    EditOrigin,
    ResourceMetadata,
    TextResourceHandle,
    Workspace
} from "../core/workspace.ts";
import type { FoldingSnapshot } from "../core/folding.ts";
import type { SelectionSet } from "../core/selections.ts";
import type { TextEditor } from "./text-editor.ts";

/** Save or permission changes can move a pane. An input reservation alone cannot. */
export function observeEditorResource(resource: TextResourceHandle, changed: () => void) {
    const { metadata } = resource;
    let last = metadata.getSnapshot();
    return metadata.subscribe(() => {
        const previous = last;
        last = metadata.getSnapshot();
        if (
            previous.inputPending === last.inputPending ||
            (Object.keys(last) as (keyof ResourceMetadata)[]).some(
                (key) => key !== "inputPending" && previous[key] !== last[key]
            )
        )
            changed();
    });
}

function ownsEditorView(editor: TextEditor) {
    return !editor.signal.aborted && editor.workspace.ownsDocumentView(editor.view);
}

export function requireLanguageView(editor: TextEditor): void {
    if (editor.signal.aborted) throwDisposed("Editor");
    if (!editor.workspace.ownsDocumentView(editor.view))
        throw new Error("Language features require a live document view.");
}

export function isMountedEditor(editor: TextEditor, workspace = editor.workspace): boolean {
    return workspace === editor.workspace && editor.element.isConnected && ownsEditorView(editor);
}

export function hasPendingInput(editor: TextEditor): boolean {
    return editor.activity().input !== "idle";
}

/** A mounted, enabled editor with no composition, insertion or replacement in progress. */
export function isEditorIdle(editor: TextEditor): boolean {
    const state = editor.getSnapshot();
    return (
        isMountedEditor(editor) &&
        !state.disabled &&
        state.input === "idle" &&
        !editor.workspace.viewInputPending(editor.view)
    );
}

/** Changes to the text, selections or fold projection can retire a view request. */
export function observeViewSource(workspace: Workspace, view: DocumentView, changed: () => void) {
    const stops = [
        workspace.observeDocument(view.documentId).subscribe(changed),
        view.subscribe(changed),
        view.folding.subscribe(changed)
    ];

    return stops;
}

export interface CapturedViewOptions {
    /** Omit for a read request. Edits require permission for this origin. */
    readonly editOrigin?: EditOrigin;
    /** Host lifecycle/input guard; call cancel when unobserved host state changes. */
    readonly available?: () => boolean;
}
export interface CapturedViewRequest {
    /** Retained view supplying the selection and folds for this pane. */
    readonly view: DocumentView;
    /** Document snapshot captured in the issuing pane. */
    readonly document: DocumentSnapshot;
    /** Selection ranges captured before the delayed operation. */
    readonly selectionSet: SelectionSet;
    /** Fold generation and ranges at capture time. */
    readonly folding: FoldingSnapshot;
    /** Aborts when the captured operation or its owner expires. */
    readonly signal: AbortSignal;
    /** Check whether the captured state still matches its owner. */
    readonly isCurrent: () => boolean;
    /** Invalidate the capture and abort work that uses its signal. */
    readonly cancel: () => void;
    /** Consume once, keeping retention through this synchronous operation. No edit authority is granted. */
    readonly commit: (operation: () => boolean) => boolean;
}

export function sameEditAuthority(before: ResourceMetadata, after: ResourceMetadata): boolean {
    const left = before.capabilities.edit,
        right = after.capabilities.edit;
    return (
        before === after ||
        (before.state === after.state &&
            (left === right ||
                (left.length === right.length && left.every((origin, index) => origin === right[index]))))
    );
}

/** Capture a request until the editor closes or its source changes. */
export function captureViewRequest(
    editor: Pick<TextEditor, "workspace" | "view" | "signal">,
    options: CapturedViewOptions = {}
): CapturedViewRequest | undefined {
    return captureRequest(editor, options, true);
}

export function captureRequest(
    { workspace, view, signal }: Pick<TextEditor, "workspace" | "view" | "signal">,
    options: CapturedViewOptions,
    selectionBound: boolean
): CapturedViewRequest | undefined {
    const { editOrigin, available = () => true } = options;
    if (signal.aborted || !workspace.ownsDocumentView(view) || !available()) return;
    const document = workspace.observeDocument(view.documentId).getSnapshot();
    if (!document) return;
    const resource = workspace.resource(document.documentId),
        permission = resource.metadata.getSnapshot();
    if (
        permission.state !== "ready" ||
        (editOrigin !== undefined && !permission.capabilities.edit.includes(editOrigin))
    )
        return;
    const selectionSet = view.getSnapshot().selectionSet,
        folding = view.folding.getSnapshot();
    const lease = workspace.acquire(document.documentId),
        abort = new AbortController();
    const notifications = workspace.createNotificationScope();
    let active = true;
    const stops: (() => void)[] = [];
    const detach = () => {
        active = false;
        for (const stop of stops.splice(0)) stop();
    };
    const release = () => {
        try {
            lease.dispose();
        } finally {
            abort.abort();
        }
    };
    const cancel = (deferred = false) => {
        if (!active) return;
        detach();
        if (deferred) notifications.afterCommand(release);
        else if (!notifications.deferCleanup(release)) release();
    };
    const matches = () => {
        return (
            !signal.aborted &&
            lease.active() &&
            workspace.ownsDocumentView(view) &&
            workspace.observeDocument(document.documentId).getSnapshot()?.revision === document.revision &&
            (!selectionBound ||
                (view.getSnapshot().selectionSet === selectionSet &&
                    folding.index.sameProjection(view.folding.getSnapshot().index))) &&
            sameEditAuthority(permission, resource.metadata.getSnapshot()) &&
            available()
        );
    };
    const isCurrent = () => {
        if (!active) return false;
        try {
            if (!matches()) cancel(true);
        } catch (error) {
            cancel(true);
            throw error;
        }
        return active;
    };
    const changed = () => {
        isCurrent();
    };
    stops.push(...observeViewSource(workspace, view, changed), resource.metadata.subscribe(changed));
    signal.addEventListener("abort", () => cancel(), { once: true, signal: abort.signal });
    if (!isCurrent()) return;
    return Object.freeze<CapturedViewRequest | undefined>({
        view,
        document,
        selectionSet,
        folding,
        signal: abort.signal,
        isCurrent,
        cancel: () => cancel(),
        commit: (operation) => {
            if (!isCurrent()) return false;
            detach();
            try {
                return operation();
            } finally {
                release();
            }
        }
    });
}
