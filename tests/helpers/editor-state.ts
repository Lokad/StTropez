import { createDecorationLayers } from "../../src/browser/decoration-layers.ts";
import { createCommandRegistry } from "../../src/browser/command-registry.ts";
import { resolveLanguageConfiguration } from "../../src/core/language-edits.ts";
import { type DocumentId, type Workspace } from "../../src/index.ts";
import { NotificationScope, Store } from "../../src/core/observable.ts";
import type { TextEditor, TextEditorSnapshot } from "../../src/browser/index.ts";

/** Editor state used by controller tests that run without a DOM. */
export function editorState(initial: Partial<TextEditorSnapshot> = {}, events = new EventTarget()) {
    const scope = new NotificationScope();
    const state = new Store<TextEditorSnapshot>(
        { disabled: false, input: "idle", focused: false, readOnly: false, ...initial },
        scope
    );
    const onEditIntent: TextEditor["onEditIntent"] = (listener, signal) => {
        const subscriptions = (["beforeinput", "compositionstart"] as const).map((kind) => {
            const notify = () => listener(kind);
            events.addEventListener(kind, notify, signal ? { signal } : {});
            return () => events.removeEventListener(kind, notify);
        });
        return () => subscriptions.forEach((stop) => stop());
    };
    return {
        ...state.observable,
        onEditIntent,
        setReadOnly(value: boolean) {
            scope.publish(state, { ...state.get(), readOnly: value });
        },
        startComposition() {
            events.dispatchEvent(new Event("compositionstart"));
        }
    };
}

/** Only the timers the controller schedules advance. */
export function editorClock(now: () => number = () => performance.now()) {
    let serial = 0;
    const timers = new Map<number, { run: () => void; delay: number }>();
    const window = Object.assign(new EventTarget(), {
        performance: { now },
        setTimeout(run: () => void, delay = 0) {
            timers.set(++serial, { run, delay });
            return serial;
        },
        clearTimeout(id: number) {
            timers.delete(id);
        }
    });
    return { window, timers };
}

/** Check the supplied methods against the public editor contract. */
export function editorDouble(methods: Partial<TextEditor>): TextEditor {
    return methods as TextEditor;
}

/** A mounted document view for language requests that do not need layout or native input. */
export function controllerEditor(
    workspace: Workspace,
    documentId: DocumentId,
    options: {
        focused?: boolean;
        focus?: () => void;
        input?: () => TextEditorSnapshot["input"];
        now?: () => number;
    } = {}
) {
    const view = workspace.createDocumentView(documentId);
    const clock = editorClock(options.now);
    const input = new EventTarget();
    const element = Object.assign(new EventTarget(), {
        isConnected: true,
        querySelector: () => input,
        ownerDocument: { defaultView: clock.window }
    });
    const lifetime = new AbortController();
    const document = () => workspace.document(documentId);
    const layers = createDecorationLayers(
        document,
        () => {},
        () => !lifetime.signal.aborted
    );
    const registry = createCommandRegistry(
        false,
        () => true,
        () => () => true,
        (): TextEditor => editor
    );
    const viewport: Partial<TextEditor["viewport"]> = {
        revealRange() {},
        revealOffset() {},
        element: new EventTarget() as HTMLDivElement
    };
    const settings = { language: resolveLanguageConfiguration() };
    const editor = editorDouble({
        ...editorState({ focused: options.focused ?? true }, element),
        workspace,
        view,
        document,
        signal: lifetime.signal,
        element: element as unknown as HTMLDivElement,
        commands: registry.commands,
        keymap: registry.keymap,
        settings: () => settings as ReturnType<TextEditor["settings"]>,
        activity: () => ({ input: options.input?.() ?? "idle", pendingDragScroll: false }),
        registerEditTransform: () => () => {},
        viewport: viewport as TextEditor["viewport"],
        decorations: layers.handle,
        focus: options.focus ?? (() => {})
    });
    return {
        editor,
        view,
        lifetime,
        timers: clock.timers,
        dispose() {
            lifetime.abort();
            registry.dispose();
            layers.dispose();
            view.dispose();
        }
    };
}
