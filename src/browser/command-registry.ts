import { throwDisposed, invalidRange } from "../core/bounds.ts";
import { listenUntil } from "./listen.ts";
import type { TextEditor } from "./text-editor.ts";

// Built-in commands from the mounted controls.
export type BuiltinCommandId =
    | "add-caret-above"
    | "add-caret-below"
    | "add-line-comment"
    | "block-comment"
    | "code-actions.apply"
    | "code-actions.dismiss"
    | "code-actions.next"
    | "code-actions.previous"
    | "code-actions.show"
    | "colors.edit"
    | "comparison.next-change"
    | "comparison.previous-change"
    | "completion.dismiss"
    | "completion.insert"
    | "completion.move-left"
    | "completion.move-right"
    | "completion.next"
    | "completion.page-next"
    | "completion.page-previous"
    | "completion.previous"
    | "completion.replace"
    | "completion.request"
    | "copy-line-down"
    | "copy-line-up"
    | "delete-backward"
    | "delete-forward"
    | "delete-lines"
    | "delete-word-backward"
    | "delete-word-forward"
    | "diagnostics.next"
    | "diagnostics.previous"
    | "find.close"
    | "find.in-selection"
    | "find.insert-line-break"
    | "find.next"
    | "find.open"
    | "find.previous"
    | "find.query-next"
    | "find.query-previous"
    | "find.replace"
    | "find.replace-all"
    | "find.replace-current"
    | "find.toolbar-close"
    | "fold.collapse"
    | "fold.collapse-all"
    | "fold.expand"
    | "fold.expand-all"
    | "go-to-line"
    | "hover.dismiss"
    | "hover.inspect"
    | "icons.pick"
    | "indent"
    | "indent-lines"
    | "insert-line-above"
    | "insert-line-below"
    | "jump-to-bracket"
    | "line-comment"
    | "links.open"
    | "move-down"
    | "move-left"
    | "move-line-down"
    | "move-line-up"
    | "move-page-down"
    | "move-page-up"
    | "move-right"
    | "move-to-document-end"
    | "move-to-document-start"
    | "move-to-line-end"
    | "move-to-line-start"
    | "move-up"
    | "move-word-backward"
    | "move-word-forward"
    | "navigation.definition"
    | "navigation.dismiss"
    | "navigation.next"
    | "navigation.open"
    | "navigation.page-down"
    | "navigation.page-up"
    | "navigation.previous"
    | "navigation.references"
    | "newline"
    | "outdent"
    | "redo"
    | "remove-line-comment"
    | "rename.dismiss"
    | "rename.preview"
    | "rename.start"
    | "rename.submit"
    | "scroll-line-down"
    | "scroll-line-up"
    | "scroll-page-down"
    | "scroll-page-up"
    | "select-all"
    | "select-all-occurrences"
    | "select-down"
    | "select-left"
    | "select-line"
    | "select-next-occurrence"
    | "select-page-down"
    | "select-page-up"
    | "select-right"
    | "select-to-document-end"
    | "select-to-document-start"
    | "select-to-line-end"
    | "select-to-line-start"
    | "select-up"
    | "select-word-backward"
    | "select-word-forward"
    | "signature.dismiss"
    | "signature.next"
    | "signature.previous"
    | "signature.request"
    | "snippet.choice-next"
    | "snippet.choice-previous"
    | "snippet.next"
    | "snippet.previous"
    | "undo"
    | "undo-caret";
// End built-in commands.
export type CommandId = BuiltinCommandId | (string & {});

export interface EditorCommand {
    readonly id: string;
    readonly label: string;
    readonly owner?: string;
    readonly category?: string;
    readonly enabled?: (argument: unknown, editor: TextEditor) => boolean;
    readonly run: (argument: unknown, editor: TextEditor) => void | boolean;
}
export interface EditorCommandInfo {
    readonly id: string;
    readonly label: string;
    readonly owner: string;
    readonly category: string;
    readonly enabled: boolean;
}
export interface KeyBindingOptions {
    /** Allow this binding to share its shortcut with another command. */
    readonly shared?: boolean;
    /** Order competing bindings when resolving a keypress. */
    readonly priority?: number;
    /** Dispatch on repeated keydown events. Defaults to false. */
    readonly repeat?: boolean;
}
// Host shortcuts default to zero. Fields and open popups claim their keys before ordinary editing.
export const builtinKeyPriority = {
    editor: -10,
    open: -9,
    signature: -8,
    hover: -7,
    completion: -6,
    renameSubmit: -5,
    quickFix: -4,
    renameDismiss: -3,
    field: -2,
    replacement: -1
} as const;
/** Register, inspect and run commands on a specific editor mount. */
export interface EditorCommands {
    /** Register a command until its signal aborts or the returned teardown runs. */
    readonly register: (
        command: EditorCommand,
        options?: KeyBindingOptions & { readonly keys?: readonly string[]; readonly signal?: AbortSignal }
    ) => () => void;
    /** Dispatch a registered command if it is enabled. */
    readonly run: (id: CommandId, argument?: unknown) => boolean;
    /** Read a registered command’s current label and enabled state. */
    readonly get: (id: CommandId, argument?: unknown) => EditorCommandInfo | undefined;
    /** List commands registered on this editor. */
    readonly list: () => readonly EditorCommandInfo[];
}
/** Bind shortcuts for this mount and forward a shared shortcut from a host control. */
export interface EditorKeymap {
    /** Bind a shortcut to a registered command and return its teardown. */
    readonly bind: (keys: string, id: CommandId, options?: KeyBindingOptions) => () => void;
    /** Remove a shortcut binding from this editor. */
    readonly unbind: (keys: string) => void;
    /** Display labels for active shortcuts on this platform, including shared bindings. */
    readonly getShortcuts: (id: CommandId) => readonly string[];
    /** Dispatch shared bindings from a host-owned control. Editor input dispatches its own keys. */
    readonly handle: (event: KeyboardEvent) => boolean;
}

const displayKeys = new Map([
    ["code:bracketleft", "["],
    ["code:bracketright", "]"],
    ["code:backslash", "\\"],
    ["code:keya", "A"],
    ["code:space", "Space"],
    ["arrowup", "↑"],
    ["arrowdown", "↓"],
    ["arrowleft", "←"],
    ["arrowright", "→"]
]);
function shortcutLabel(sequence: string, apple: boolean): string {
    return sequence.replace(/[^+\s]+/g, (key) => {
        const lower = key.toLowerCase();
        if (lower === "mod") return apple ? "Cmd" : "Ctrl";
        if (apple && lower === "meta") return "Cmd";
        return displayKeys.get(lower) ?? (key.length === 1 ? key.toUpperCase() : key);
    });
}
const modifiers = ["ctrl", "meta", "alt", "shift"];
const namedKey =
    /^(?:enter|tab|space|plus|escape|backspace|delete|insert|home|end|page(?:up|down)|arrow(?:up|down|left|right)|f[1-9]\d?|contextmenu|pause|printscreen|clear|help|capslock|scrolllock|numlock|copy|cut|paste|undo|redo|select|find|cancel|audiovolume(?:up|down|mute)|media(?:playpause|stop|tracknext|trackprevious))$/;
export function isModifierKey(key: string): boolean {
    return ["Control", "Meta", "Alt", "Shift"].includes(key);
}
function stroke(text: string, apple: boolean): string {
    const parts = text.toLowerCase().split("+"),
        key = parts.pop()!;
    const names = parts.map((part) => (part === "mod" ? (apple ? "meta" : "ctrl") : part));
    if (
        !(/^[^\s\p{C}]\p{M}*$/u.test(key) || namedKey.test(key) || /^code:[a-z][a-z0-9]*$/.test(key)) ||
        names.some((part) => !modifiers.includes(part)) ||
        new Set(names).size !== names.length
    )
        throw new TypeError(`Invalid key stroke: ${text}`);
    return [...modifiers.filter((name) => names.includes(name)), key].join("+");
}

// Resolve punctuation shortcuts from the position and legend together. The same position
// can carry different shortcut keys on French and US keyboards. Shift remains a modifier.
const punctuationByCode = new Map<string, Readonly<Record<string, string>>>([
    ["Comma", { ";": ".", ".": "." }],
    ["Period", { ":": "/", "/": "/", ".": ".", ">": "." }],
    ["Slash", { "/": "/", "?": "/" }],
    ["Minus", { ")": "[", "°": "[" }],
    ["BracketLeft", { "[": "[", "{": "[", Dead: "]", "^": "]", "¨": "]" }],
    ["BracketRight", { "]": "]", "}": "]" }],
    ["Backslash", { "\\": "\\", "|": "\\", "*": "\\", µ: "\\" }]
]);

type Binding = Readonly<{ id: string; keys: string; shared: boolean; priority: number; repeat: boolean }>;
type Strokes = Map<string, readonly Binding[]>;
// A shadow-tree key event can expose a different target after dispatch finishes.
function chordTarget(event: KeyboardEvent): EventTarget | null {
    return event.composedPath()[0] ?? event.target;
}

type CommandScope = {
    conflicts: (id: string) => boolean;
    bind: EditorKeymap["bind"];
    removeBindings: (id: string) => void;
};

export function commandRegistration(
    entries: Map<string, EditorCommand>,
    scopes: readonly CommandScope[],
    owner: () => AbortSignal
): EditorCommands["register"] {
    return (command, shortcuts) => {
        const signal = shortcuts?.signal;
        signal?.throwIfAborted();
        const entry = Object.freeze({ ...command });
        if (!entry.id.trim() || !entry.label.trim() || scopes.some((scope) => scope.conflicts(entry.id))) {
            throw new Error(`Cannot register command: ${entry.id}`);
        }
        entries.set(entry.id, entry);
        function unregister() {
            if (entries.get(entry.id) !== entry) return;
            signal?.removeEventListener("abort", unregister);
            entries.delete(entry.id);
            for (const scope of scopes) scope.removeBindings(entry.id);
        }
        try {
            for (const keys of shortcuts?.keys ?? []) {
                for (const scope of scopes) scope.bind(keys, entry.id, shortcuts);
            }
            signal?.addEventListener("abort", unregister, { once: true, signal: owner() });
        } catch (error) {
            unregister();
            throw error;
        }
        return unregister;
    };
}

/** Bindings, held shortcuts and pending chords belong to one mounted view. */
export function createCommandRegistry(
    apple: boolean,
    available: () => boolean,
    chordCurrent: () => () => boolean,
    pane: () => TextEditor,
    shared?: ReadonlyMap<string, EditorCommand>
) {
    const entries = new Map<string, EditorCommand>();
    const bindings = new Map<string, Strokes>();
    const held = new Set<string>();
    let disposed = false;
    let prefix:
        | {
              keys: Strokes;
              event: KeyboardEvent;
              target: EventTarget | null;
              current: () => boolean;
              listeners: AbortController;
              timer: number;
          }
        | undefined;
    function reset() {
        if (!prefix) return;
        clearTimeout(prefix.timer);
        prefix.listeners.abort();
        prefix = undefined;
    }
    const lookup = (id: string) => (disposed ? undefined : (entries.get(id) ?? shared?.get(id)));
    const enabled = (entry: EditorCommand, argument?: unknown) =>
        available() && (entry.enabled?.(argument, pane()) ?? true);
    const describe = (entry: EditorCommand, argument?: unknown): EditorCommandInfo =>
        Object.freeze({
            id: entry.id,
            owner: entry.owner ?? "host",
            label: entry.label,
            category: entry.category ?? "General",
            enabled: enabled(entry, argument)
        });
    function remove(first: string, last: string, keep?: (binding: Binding) => boolean) {
        const group = bindings.get(first);
        const choices = group?.get(last);
        if (!group || !choices) return;
        const remaining = keep ? choices.filter(keep) : [];
        if (remaining.length === choices.length) return;
        reset();
        if (remaining.length) group.set(last, remaining);
        else {
            group.delete(last);
            if (!group.size) bindings.delete(first);
        }
    }
    const scope: CommandScope = {
        conflicts: (id) => {
            if (disposed) throwDisposed("Editor");
            return !!lookup(id);
        },
        bind: (...args) => keymap.bind(...args),
        removeBindings(id) {
            reset();
            for (const [first, group] of bindings) {
                for (const last of group.keys()) remove(first, last, (binding) => binding.id !== id);
            }
        }
    };
    const commands: EditorCommands = Object.freeze<EditorCommands>({
        register: commandRegistration(entries, [scope], () => pane().signal),
        run(id, argument) {
            const entry = lookup(id);
            if (!entry) {
                if (disposed) return false;
                throw new Error(`Unknown command: ${id}. Register it before running it.`);
            }
            return enabled(entry, argument) && lookup(id) === entry && entry.run(argument, pane()) !== false;
        },
        get(id, argument) {
            const entry = lookup(id);
            return entry && describe(entry, argument);
        },
        list: () =>
            Object.freeze(
                (disposed ? [] : [...entries.values(), ...(shared?.values() ?? [])]).map((entry) => describe(entry))
            )
    });
    function sequence(keys: string) {
        const parts = keys.trim().split(/\s+/);
        if (parts.length > 2) throw new TypeError("A binding accepts one stroke or a two-stroke chord.");
        return [stroke(parts[0]!, apple), parts[1] ? stroke(parts[1], apple) : ""] as const;
    }
    function handle(event: KeyboardEvent, sharedOnly: boolean, execute: (id: string) => boolean): boolean {
        if (event.defaultPrevented && prefix?.event === event) return false;
        if (
            event.defaultPrevented ||
            event.isComposing ||
            event.keyCode === 229 ||
            event.getModifierState("AltGraph") ||
            !event.cancelable
        ) {
            reset();
            return false;
        }
        if (isModifierKey(event.key)) return false;
        const code = event.code || event.key;
        if (event.repeat && held.has(code)) {
            event.preventDefault();
            return true;
        }
        const modifiers =
            (event.ctrlKey ? "ctrl+" : "") + (event.metaKey ? "meta+" : "") + (event.altKey ? "alt+" : "");
        const mods = modifiers + (event.shiftKey ? "shift+" : "");
        const character = event.key === " " ? "space" : event.key === "+" ? "plus" : event.key.toLowerCase();
        const legends =
            (event.ctrlKey || event.metaKey) && !event.altKey ? punctuationByCode.get(event.code) : undefined;
        const punctuation = legends && Object.hasOwn(legends, event.key) ? legends[event.key] : undefined;
        const key = mods + (punctuation ?? character);
        const physical = mods + "code:" + event.code.toLowerCase();
        // Other symbols and digits can require Shift to produce their binding.
        const shiftedCharacter = punctuation === undefined && event.shiftKey && /^[\p{P}\p{S}0-9]$/u.test(event.key);
        function match(table: ReadonlyMap<string, unknown>): string {
            if (table.has(key)) return key;
            if (shiftedCharacter && !table.has(physical)) return modifiers + character;
            return physical;
        }
        const pending = prefix,
            group = bindings.get(match(bindings));
        if (!group && !pending) return false;
        reset();
        if (!available()) return false;
        const accept = (group: Strokes, stroke: string) =>
            group.get(stroke)?.some((binding) => {
                if ((sharedOnly && !binding.shared) || !group.get(stroke)?.includes(binding)) return false;
                if (event.repeat && !binding.repeat) {
                    const entry = lookup(binding.id);
                    return !!entry && enabled(entry);
                }
                if (!execute(binding.id)) return false;
                if (!binding.repeat) held.add(code);
                return true;
            });
        if (pending && pending.target === chordTarget(event) && pending.current()) {
            const suffix = match(pending.keys);
            const bound = pending.keys.get(suffix)?.some((binding) => !sharedOnly || binding.shared);
            if (key === "escape" || bound) {
                if (key !== "escape") accept(pending.keys, suffix);
                event.preventDefault();
                return true;
            }
        }
        if (!group) return false;
        if (group.has("")) {
            if (!accept(group, "")) return false;
        } else {
            if (sharedOnly && ![...group.values()].some((choices) => choices.some((binding) => binding.shared)))
                return false;
            const listeners = new AbortController(),
                listen = listenUntil(listeners.signal);
            const target = chordTarget(event);
            listen(target, "focusout", reset);
            listen(target, "compositionstart", reset);
            listen(event.view, "blur", reset);
            prefix = {
                keys: group,
                event,
                target,
                current: chordCurrent(),
                listeners,
                timer: window.setTimeout(reset, 1500)
            };
        }
        event.preventDefault();
        return true;
    }
    const keymap: EditorKeymap = Object.freeze<EditorKeymap>({
        bind(keys, id, options) {
            if (disposed) throwDisposed("Editor");
            const [first, last] = sequence(keys);
            if (!lookup(id)) throw new Error(`Unknown command: ${id}`);
            const group: Strokes = bindings.get(first) ?? new Map(),
                choices = group.get(last) ?? [],
                priority = options?.priority ?? 0;
            if (!Number.isFinite(priority)) invalidRange("key binding priority");
            if (last ? group.has("") : group.size && !group.has("")) throw new Error(`Key binding conflicts: ${keys}`);
            const binding = {
                id,
                keys: keys.trim().replace(/\s+/g, " "),
                shared: options?.shared ?? false,
                priority,
                repeat: options?.repeat ?? false
            };
            reset();
            group.set(
                last,
                [binding, ...choices].sort((a, b) => b.priority - a.priority)
            );
            bindings.set(first, group);
            return () => remove(first, last, (candidate) => candidate !== binding);
        },
        unbind(keys) {
            remove(...sequence(keys));
        },
        getShortcuts(id) {
            const keys: string[] = [];
            for (const group of bindings.values())
                for (const choices of group.values()) {
                    const binding = choices.find((choice) => choice.id === id);
                    if (binding) {
                        const label = shortcutLabel(binding.keys, apple);
                        if (!keys.includes(label)) keys.push(label);
                    }
                }
            return Object.freeze(keys);
        },
        handle: (event) => handle(event, true, commands.run)
    });
    function releaseKey(event?: KeyboardEvent) {
        if (event) held.delete(event.code || event.key);
        else held.clear();
    }
    return {
        commands,
        keymap,
        scope,
        reset,
        releaseKey,
        handleEditor: (event: KeyboardEvent, execute: (id: string) => boolean) => handle(event, false, execute),
        dispose() {
            disposed = true;
            reset();
            bindings.clear();
            entries.clear();
        }
    };
}
