import type { DocumentSnapshot } from "../core/workspace.ts";
import { onAbort } from "./listen.ts";
import { requireLanguageView } from "./captured-view.ts";
import { retainLspDocument, type LspDocumentOwner, type PrepareLanguageRequest } from "../protocol/lsp-client.ts";
import type { LspWorkspace } from "../protocol/lsp-workspace.ts";
import type { DocumentationOptions } from "./documentation.ts";
import {
    mountCompletion,
    type CompletionController,
    type CompletionControllerOptions
} from "./completion-controller.ts";
import {
    mountDiagnostic,
    type DiagnosticController,
    type DiagnosticControllerOptions
} from "./diagnostic-controller.ts";
import { mountHover, type HoverController, type HoverControllerOptions } from "./hover-controller.ts";
import type { HoverPopupAction } from "./hover-popup.ts";
import {
    mountDocumentColors,
    type DocumentColorController,
    type DocumentColorControllerOptions
} from "./document-color-controller.ts";
import {
    mountDocumentLinks,
    type DocumentLinkController,
    type DocumentLinkControllerOptions
} from "./document-link-controller.ts";
import type { TextEditor } from "./text-editor.ts";
import { mountSignature, type SignatureController, type SignatureControllerOptions } from "./signature-controller.ts";
import { mountOccurrences, type OccurrencesController } from "./lsp-highlights.ts";
import {
    mountCodeActions,
    type CodeActionController,
    type CodeActionControllerOptions
} from "./code-action-controller.ts";
import { mountLanguageCommands, type CommandEditReviewer, type ServerCommands } from "./language-command.ts";
import {
    mountNavigation,
    type NavigationController,
    type NavigationControllerOptions
} from "./navigation-controller.ts";
import { mountRename, type RenameController, type RenameControllerOptions } from "./rename-controller.ts";

type FeatureOptions = {
    navigation: NavigationControllerOptions;
    rename: RenameControllerOptions;
    serverCommands: object;
    codeActions: CodeActionControllerOptions;
    completion: CompletionControllerOptions;
    diagnostics: DiagnosticControllerOptions;
    hover: HoverControllerOptions;
    signature: SignatureControllerOptions;
    occurrences: Readonly<{ delayMs?: number }>;
    colors: DocumentColorControllerOptions;
    links: DocumentLinkControllerOptions;
};
export type LanguageRefusal = "view-unavailable" | "disconnected" | "unsupported";
export type LanguageServices = Pick<EditorLanguageOptions, "documents" | "onError">;
/** Features and their controls are enabled unless the host disables them. */
export interface EditorLanguageOptions {
    /** Supply project documents for cross-file requests. */
    readonly documents?: (() => readonly DocumentSnapshot[]) | undefined;
    /** Receive exceptions from this attachment. */
    readonly onError?: ((error: unknown) => void) | undefined;
    /** Run host preparation before sending a language request. */
    readonly prepare?: PrepareLanguageRequest | undefined;
    /** Enable execution of authorized server commands on this attachment. */
    readonly serverCommands?: false | Record<string, never>;
    /** Authorize and open links from documentation and document-link results. */
    readonly linkPolicy?: DocumentationOptions;
    /** Review server-command edits before applying them to the workspace. */
    readonly reviewCommandEdit?: CommandEditReviewer;
    /** Configure definition and reference lookup, or disable it for this pane. */
    readonly navigation?: false | NavigationControllerOptions | undefined;
    /** Configure symbol renaming, or disable it for this pane. */
    readonly rename?: false | RenameControllerOptions | undefined;
    /** Configure code actions, or disable them for this pane. */
    readonly codeActions?: false | CodeActionControllerOptions | undefined;
    /** Configure completion, or disable it for this pane. */
    readonly completion?: false | CompletionControllerOptions | undefined;
    /** Configure diagnostics, or disable them for this pane. */
    readonly diagnostics?: false | DiagnosticControllerOptions | undefined;
    /** Configure hover documentation, or disable it for this pane. */
    readonly hover?: false | HoverControllerOptions | undefined;
    /** Configure signature help, or disable it for this pane. */
    readonly signature?: false | SignatureControllerOptions | undefined;
    /** Configure symbol occurrence highlighting, or disable it for this pane. */
    readonly occurrences?: false | Readonly<{ delayMs?: number }> | undefined;
    /** Configure document colors, or disable them for this pane. */
    readonly colors?: false | DocumentColorControllerOptions | undefined;
    /** Configure document links, or disable them for this pane. */
    readonly links?: false | DocumentLinkControllerOptions | undefined;
}
export interface EditorLanguageControllers {
    readonly navigation: NavigationController;
    readonly rename: RenameController;
    readonly serverCommands: ServerCommands;
    readonly codeActions: CodeActionController;
    readonly completion: CompletionController;
    readonly diagnostics: DiagnosticController;
    readonly hover: HoverController;
    readonly signature: SignatureController;
    readonly occurrences: OccurrencesController;
    readonly colors: DocumentColorController;
    readonly links: DocumentLinkController;
}
/** Enabled controllers share the attachment lifetime. A runtime flag makes its controller optional. */
export type EditorLanguageAttachment<O extends EditorLanguageOptions = EditorLanguageOptions> = Readonly<
    Omit<
        EditorLanguageControllers,
        keyof {
            [
                K in keyof O as Pick<O, K> extends Partial<Record<K, infer Setting>>
                    ? Extract<Setting, false> extends never
                        ? never
                        : K
                    : never
            ]: true;
        }
    > &
        Partial<
            Omit<
                EditorLanguageControllers,
                keyof {
                    [K in keyof O as Pick<O, K> extends Record<K, false> ? K : never]: true;
                }
            >
        > & {
            /** Release the features installed by this attachment. */
            dispose(): void;
        }
>;

type Mounts = {
    [K in keyof EditorLanguageControllers]: (
        editor: TextEditor,
        owner: LspDocumentOwner,
        options: FeatureOptions[K] & LanguageServices,
        features: Partial<EditorLanguageControllers>,
        attachment: EditorLanguageOptions
    ) => EditorLanguageControllers[K];
};
function linkAction(
    features: Partial<EditorLanguageControllers>,
    policy: DocumentationOptions | undefined,
    at: number,
    current?: () => boolean
) {
    const link = features.links?.linkAt(at);
    const open = policy?.openLink;
    if (!link || !open || (link.target === null ? !link.canResolve : policy?.canOpenLink?.(link.target) === false))
        return;
    return {
        from: link.from,
        to: link.to,
        open() {
            void link.open((uri) => {
                if (current?.() !== false && policy?.canOpenLink?.(uri) !== false) open(uri);
            });
        }
    };
}
const mounts: Mounts = {
    serverCommands: (editor, owner, settings, _, host) =>
        mountLanguageCommands(editor, owner, settings, host.reviewCommandEdit),
    codeActions: (editor, owner, settings, _, host) =>
        mountCodeActions(editor, owner, settings, host.reviewCommandEdit),
    navigation: (editor, owner, settings, features, host) =>
        mountNavigation(editor, owner, {
            ...settings,
            linkAt: settings.linkAt ?? ((at) => linkAction(features, host.linkPolicy, at))
        }),
    rename: mountRename,
    diagnostics: mountDiagnostic,
    hover(editor, owner, settings, features, options) {
        const diagnostics = settings.diagnostics ?? features.diagnostics;
        const popup = settings.control === true ? {} : settings.control;
        if (!popup) return mountHover(editor, owner, { ...settings, ...(diagnostics && { diagnostics }) });
        return mountHover(
            editor,
            owner,
            { ...settings, ...(diagnostics && { diagnostics }), control: { ...popup, ...options.linkPolicy } },
            (point, state) => {
                const actions: HoverPopupAction[] = [];
                const { anchor, head } = editor.view.getSnapshot().selection;
                const inSelection = point.offset >= Math.min(anchor, head) && point.offset <= Math.max(anchor, head);
                const hasFix =
                    state.diagnostics.length ||
                    (inSelection &&
                        features.codeActions?.getSnapshot().choices.some((choice) => choice.disabled === null));
                if (hasFix && features.codeActions && editor.commands.get("code-actions.show")?.enabled) {
                    actions.push({
                        label: "Code actions",
                        run() {
                            if (
                                !inSelection &&
                                editor.reveal({ from: point.offset, revision: point.revision }, { select: true })
                                    .status !== "done"
                            )
                                return;
                            editor.commands.run("code-actions.show");
                        }
                    });
                }
                const mark =
                    options.colors !== false &&
                    options.colors?.control !== false &&
                    features.colors?.colorAt(point.offset);
                if (mark)
                    actions.push({
                        label: "Edit color",
                        run: () => {
                            features.colors?.openPicker(mark);
                        }
                    });
                const link = linkAction(
                    features,
                    options.linkPolicy,
                    point.offset,
                    () => features.hover?.getSnapshot() === state
                );
                if (link) actions.push({ label: "Open link", run: link.open });
                return actions;
            }
        );
    },
    completion: mountCompletion,
    signature: (editor, owner, settings, _, host) => mountSignature(editor, owner, settings, host.linkPolicy),
    occurrences: mountOccurrences,
    colors: mountDocumentColors,
    links: mountDocumentLinks
};

type Binding = { owner: LspDocumentOwner; users: number; features: Set<keyof EditorLanguageControllers> };
const bindings = new WeakMap<TextEditor, Map<LspWorkspace, Binding>>();

/** Independently mounted panels on the same editor and provider share its source binding. */
export function attachEditorLanguage(editor: TextEditor, provider: LspWorkspace): EditorLanguageAttachment<{}>;
export function attachEditorLanguage<O extends EditorLanguageOptions>(
    editor: TextEditor,
    provider: LspWorkspace,
    options: O & Record<Exclude<keyof O, keyof EditorLanguageOptions>, never>
): EditorLanguageAttachment<O>;
export function attachEditorLanguage(
    editor: TextEditor,
    provider: LspWorkspace,
    options: EditorLanguageOptions = {}
): EditorLanguageAttachment {
    requireLanguageView(editor);
    if (!provider.ownsWorkspace(editor.workspace))
        throw new Error("Attach a language provider from the editor's workspace.");
    const scope = editor.workspace.createNotificationScope();
    scope.assertWritable();
    const providers = bindings.get(editor) ?? new Map<LspWorkspace, Binding>();
    for (const active of providers.values()) {
        for (const feature of active.features)
            if (options[feature] !== false) {
                throw new Error(`The editor already has a ${feature} attachment. Dispose it before attaching another.`);
            }
    }
    const binding = providers.get(provider) ?? {
        owner: retainLspDocument(provider, editor.view.documentId),
        users: 0,
        features: new Set<keyof EditorLanguageControllers>()
    };
    bindings.set(editor, providers);
    providers.set(provider, binding);
    binding.users++;
    let disposed = false;
    const features: { -readonly [K in keyof EditorLanguageControllers]?: EditorLanguageControllers[K] } = {};
    const commands: (() => void)[] = [];
    function atCaret(id: string, label: string, action: (at: number) => (() => void) | undefined) {
        const selected = () => action(editor.view.getSnapshot().selection.head);
        commands.push(
            editor.commands.register({
                id,
                label,
                owner: "editor",
                category: "Language",
                enabled: () => !!selected(),
                run: () => selected()?.()
            })
        );
    }
    const owner: LspDocumentOwner = { ...binding.owner, prepare: options.prepare };
    function mount<K extends keyof EditorLanguageControllers>(key: K) {
        const settings = options[key];
        if (settings === false) return;
        features[key] = mounts[key](
            editor,
            owner,
            { control: true, paint: true, ...settings, documents: options.documents, onError: options.onError },
            features,
            options
        );
        binding.features.add(key);
    }
    function dispose() {
        if (disposed || scope.deferCleanup(dispose)) return;
        disposed = true;
        for (const command of commands) command();
        for (const feature of Object.values(features).reverse()) feature.dispose();
        for (const key of Object.keys(features) as (keyof EditorLanguageControllers)[]) binding.features.delete(key);
        if (!--binding.users) {
            providers.delete(provider);
            binding.owner.dispose();
        }
        editor.signal.removeEventListener("abort", dispose);
    }
    try {
        for (const key of Object.keys(mounts) as (keyof EditorLanguageControllers)[]) mount(key);
        if (features.links && options.linkPolicy?.openLink) {
            atCaret("links.open", "Open link", (at) => linkAction(features, options.linkPolicy, at)?.open);
        }
        if (features.colors && options.colors !== false && options.colors?.control !== false)
            atCaret("colors.edit", "Edit color", (at) => {
                const mark = !editor.getSnapshot().readOnly && features.colors?.colorAt(at);
                if (mark)
                    return () => {
                        features.colors?.openPicker(mark);
                    };
            });
        onAbort(editor.signal, dispose);
        return Object.freeze({ ...features, dispose });
    } catch (error) {
        dispose();
        throw error;
    }
}
