import type { LanguageServices } from "./editor-language.ts";
import { isMountedEditor, isEditorIdle } from "./captured-view.ts";
import { emptyList } from "../core/empty-list.ts";
import type { LspDocumentOwner } from "../protocol/lsp-client.ts";
import { Store } from "../core/observable.ts";
import type { Observable } from "../core/observable.ts";
import type { LspDiagnostic, LspDiagnostics } from "../protocol/index.ts";
import type { InlineDecoration } from "./viewport.ts";
import type { TextEditor } from "./text-editor.ts";
import { builtinKeyPriority } from "./command-registry.ts";
import { showControlNotice } from "./control-notice.ts";

export interface EditorDiagnostic extends Pick<LspDiagnostic, "message" | "severity" | "source" | "code" | "tags"> {
    /** Inclusive start in UTF-16 document offsets. */
    readonly from: number;
    /** Exclusive end in UTF-16 document offsets. */
    readonly to: number;
    /** Select this diagnostic’s current range in the issuing pane. */
    readonly select: () => boolean;
}

const severities = ["error", "warning", "information", "hint"] as const;

/** The same marks serve provider pushes and host-supplied diagnostics. */
export function diagnosticDecoration({
    from,
    to,
    severity,
    tags
}: Pick<EditorDiagnostic, "from" | "to"> & Partial<Pick<LspDiagnostic, "severity" | "tags">>): InlineDecoration {
    const level = severities[(severity ?? 1) - 1] ?? "error";
    const deprecated = tags?.includes(2) ? " st-deprecated" : "";
    return { from, to, className: `st-diagnostic st-diagnostic-${level}${deprecated}` };
}

export interface DiagnosticSnapshot {
    readonly diagnostics: readonly EditorDiagnostic[];
    readonly diagnosticRevision: number;
    readonly diagnosticsPending: boolean;
    readonly unversionedDiagnostics: readonly string[];
}
export interface DiagnosticControllerOptions {
    /** Show diagnostic markers in the editor. */
    readonly paint?: boolean;
}
export interface DiagnosticController extends Observable<DiagnosticSnapshot> {
    readonly dispose: () => void;
}

const empty: DiagnosticSnapshot = Object.freeze({
    diagnostics: emptyList,
    diagnosticRevision: -1,
    diagnosticsPending: false,
    unversionedDiagnostics: emptyList
});

/** Displays pushed diagnostics for one view, including positions mapped while analysis is pending. */
export function mountDiagnostic(
    editor: TextEditor,
    { scope, binding }: LspDocumentOwner,
    options: DiagnosticControllerOptions & LanguageServices
): DiagnosticController {
    const { workspace } = editor;
    const source = scope.observeDiagnostics(binding);
    const layer = options.paint ? editor.decorations.add({ order: 40 }) : undefined;
    const notifications = workspace.createNotificationScope(options.onError);
    const cell = new Store<DiagnosticSnapshot>(empty, notifications);
    const commands = new AbortController();
    let last: EditorDiagnostic | undefined;
    let displayed: LspDiagnostics | null = null,
        disposed = false,
        stop: (() => void) | undefined;
    const available = () => !disposed && isMountedEditor(editor);
    const clear = () => {
        displayed = null;
        last = undefined;
        if (cell.get() !== empty) {
            layer?.clear();
            notifications.publish(cell, empty);
        }
    };
    const update = () => {
        const state = source.getSnapshot(),
            result = state.result;
        if (!stop || !result || !available() || !state.isPlacementCurrent()) {
            clear();
            return;
        }
        if (result === displayed) return;
        displayed = result;
        last = undefined;
        const diagnostics: EditorDiagnostic[] = [],
            messages: string[] = [];
        for (const item of result.items) {
            const { from, to, message, severity, code, tags } = item;
            if (from === null || to === null) {
                messages.push(message + " (range outside the current snapshot)");
                continue;
            }
            if (result.freshness === "unversioned") messages.push(message + " (provider version unknown)");
            const select = (): boolean => {
                notifications.assertWritable();
                const now = source.getSnapshot();
                if (
                    !available() ||
                    displayed !== result ||
                    now.result !== result ||
                    !now.isPlacementCurrent() ||
                    cell.get().diagnostics !== diagnostics ||
                    !isEditorIdle(editor)
                )
                    return false;
                return (
                    editor.reveal({ from, to, revision: result.snapshotRevision }, { select: true, focus: true })
                        .status === "done"
                );
            };
            diagnostics.push(
                Object.freeze({
                    from,
                    to,
                    message,
                    severity,
                    source: item.source,
                    select,
                    ...(code !== undefined && { code }),
                    ...(tags && { tags })
                })
            );
        }
        layer?.set(result.snapshotRevision, diagnostics.map(diagnosticDecoration));
        notifications.publish(
            cell,
            Object.freeze({
                diagnostics: Object.freeze(diagnostics),
                diagnosticRevision: result.snapshotRevision,
                diagnosticsPending: state.status === "pending",
                unversionedDiagnostics: Object.freeze(messages)
            })
        );
    };
    const dispose = () => {
        if (disposed || notifications.deferCleanup(dispose)) return;
        cell.close("Diagnostic controller", () => {
            disposed = true;
            commands.abort();
            stop?.();
            clear();
            layer?.dispose();
        });
    };
    try {
        stop = source.subscribe(update);
        for (const forward of [true, false]) {
            editor.commands.register(
                {
                    id: forward ? "diagnostics.next" : "diagnostics.previous",
                    label: forward ? "Next problem" : "Previous problem",
                    owner: "editor",
                    category: "Diagnostics",
                    enabled: () => !!cell.get().diagnostics.length && isEditorIdle(editor),
                    run: () => {
                        const diagnostics = [...cell.get().diagnostics].sort((a, b) => a.from - b.from);
                        const { anchor, head } = editor.view.getSnapshot().selection;
                        const index = last && anchor === last.from && head === last.to ? diagnostics.indexOf(last) : -1;
                        let item: EditorDiagnostic | undefined;
                        if (index >= 0) item = diagnostics.at((index + (forward ? 1 : -1)) % diagnostics.length);
                        else if (forward) item = diagnostics.find((mark) => mark.from > head) ?? diagnostics[0];
                        else {
                            const next = diagnostics.findIndex((mark) => mark.from >= head);
                            item = diagnostics.at(next > 0 ? next - 1 : -1);
                        }
                        if (!item?.select()) return false;
                        last = item;
                        if (
                            !editor.commands.get("hover.inspect")?.enabled ||
                            !editor.commands.run("hover.inspect", item.from)
                        )
                            showControlNotice(editor, item.message);
                        return true;
                    }
                },
                { keys: [forward ? "F8" : "Shift+F8"], priority: builtinKeyPriority.editor, signal: commands.signal }
            );
        }
        update();
    } catch (error) {
        dispose();
        throw error;
    }
    return Object.freeze({ ...cell.observable, dispose });
}
