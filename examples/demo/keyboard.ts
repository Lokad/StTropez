import { discoverIndentationFolds, Workspace } from "../../src/index.ts";
import { createFoldingController, mountTextEditor, type FoldingController } from "../../src/browser/index.ts";
import { keyboardSteps, type KeyboardStep, type SampleState } from "./keyboard-steps.ts";
import "./keyboard.css";

function element<T extends HTMLElement>(id: string) {
    return document.getElementById(id) as T;
}

const setup = element<HTMLFormElement>("setup");
const layout = element<HTMLSelectElement>("layout");
const source = element<HTMLSelectElement>("source");
const pane = element("pane");
const plain = element<HTMLTextAreaElement>("plain");
const next = element<HTMLButtonElement>("next");
const results: ReturnType<typeof outcome>[] = [];
let steps: KeyboardStep[] = [];
let position = 0;
let current: ReturnType<typeof mount> | undefined;
let layoutKeys: Record<string, string | null> | null = null;

function traceEvent(event: Event, target: "editor" | "plain") {
    const common = { type: event.type, target, timeStamp: event.timeStamp, isTrusted: event.isTrusted };
    if (event instanceof KeyboardEvent) {
        return {
            ...common,
            key: event.key,
            code: event.code,
            keyCode: event.keyCode,
            location: event.location,
            ctrlKey: event.ctrlKey,
            shiftKey: event.shiftKey,
            altKey: event.altKey,
            metaKey: event.metaKey,
            altGraph: event.getModifierState("AltGraph"),
            repeat: event.repeat,
            isComposing: event.isComposing
        };
    }
    if (event instanceof InputEvent) {
        return { ...common, inputType: event.inputType, data: event.data, isComposing: event.isComposing };
    }
    if (event instanceof CompositionEvent) return { ...common, data: event.data };
    return common;
}

function mount(step: KeyboardStep) {
    const workspace = new Workspace();
    const file = workspace.createTextResource({ scope: "keyboard", resource: step.id, variant: "working" }, "Sample", {
        value: step.seed ?? ""
    });
    const editor = mountTextEditor(pane, workspace, file.id, {
        ariaLabel: "Sample editor",
        settings: {
            language: {
                tabSize: 2,
                insertSpaces: true,
                lineComment: "//",
                pairs: ["()", "[]", "{}", "''", '""'].map((pair) => ({ open: pair[0]!, close: pair[1]! }))
            }
        }
    });
    const [anchor, head] = step.selection ?? [0, 0];
    editor.view.setSelection({ expectedRevision: workspace.document(file.id).revision, selection: { anchor, head } });
    plain.value = step.plain === "compare" ? (step.seed ?? "") : "";
    plain.setSelectionRange(anchor, head);
    element("plain-label").hidden = element("focus-controls").hidden = !step.plain;
    let taskRan = false;
    editor.commands.register(
        {
            id: "sample.quickFix",
            label: "Sample quick fix",
            run() {
                taskRan = true;
            }
        },
        { keys: ["Mod+."] }
    );
    let folds: FoldingController | undefined;
    if (step.id === "fold" || step.id === "unfold") {
        folds = createFoldingController(
            editor,
            (doc) => discoverIndentationFolds(doc.buffer, { group: "function", tabSize: 2 }),
            { delayMs: 0, ...(step.folded && { initiallyCollapseGroup: "function" }) }
        );
    }
    const events: ReturnType<typeof traceEvent>[] = [];
    function snapshot(): SampleState {
        const selection = editor.view.getSnapshot().selection;
        const backwards = plain.selectionDirection === "backward";
        return {
            text: workspace.document(file.id).text(),
            anchor: selection.anchor,
            head: selection.head,
            folded: editor.view.folding.getSnapshot().index.collapsedCount > 0,
            quickFix: taskRan,
            plain: plain.value,
            plainAnchor: backwards ? plain.selectionEnd : plain.selectionStart,
            plainHead: backwards ? plain.selectionStart : plain.selectionEnd
        };
    }
    let before: SampleState | undefined;
    function arm() {
        if (before || (folds && folds.getSnapshot().status !== "ready")) return;
        before = snapshot();
        if (step.plain === "compare") plain.focus();
        else editor.focus();
        element("status").textContent = "Waiting for input.";
    }
    const stopFolds = folds?.subscribe(arm);
    const listeners = new AbortController();
    const types = [
        "keydown",
        "keyup",
        "beforeinput",
        "input",
        "compositionstart",
        "compositionupdate",
        "compositionend",
        "copy",
        "cut",
        "paste"
    ];
    function passed() {
        if (!before || editor.getSnapshot().composing) return false;
        if (folds && (folds.getSnapshot().status !== "ready" || before.folded === snapshot().folded)) return false;
        if (!events.some((event) => event.type === "keydown")) return false;
        if (step.plain !== "clipboard" && events.some((event) => event.type === "paste")) return false;
        return step.matches(snapshot(), events);
    }
    function refresh() {
        if (listeners.signal.aborted) return;
        next.disabled = !passed();
        element("status").textContent = next.disabled
            ? "Waiting for the expected result."
            : "Expected result observed.";
    }
    for (const target of ["plain", "editor"] as const) {
        const field = target === "plain" ? plain : editor.element;
        for (const type of types) {
            field.addEventListener(
                type,
                (event) => {
                    if (!before) return;
                    events.push(traceEvent(event, target));
                    queueMicrotask(refresh);
                },
                { capture: true, signal: listeners.signal }
            );
        }
    }
    const stopView = editor.view.subscribe(() => queueMicrotask(refresh));
    arm();
    return {
        step,
        events,
        before: () => before,
        snapshot,
        passed,
        focus: editor.focus,
        dispose() {
            listeners.abort();
            stopView();
            stopFolds?.();
            folds?.dispose();
            editor.dispose();
        }
    };
}

function outcome(trial: ReturnType<typeof mount>, result: "passed" | "different" | "in-progress") {
    return {
        id: trial.step.id,
        prompt: trial.step.prompt,
        expected: trial.step.expected,
        result,
        before: trial.before() ?? null,
        after: trial.snapshot(),
        events: trial.events
    };
}

function showStep() {
    const step = steps[position];
    element("trial").hidden = !step;
    const passes = results.filter((row) => row.result === "passed").length;
    element("summary").textContent =
        `${results.length} of ${steps.length} steps recorded. ${passes} passed, ${results.length - passes} differed.`;
    if (!step) {
        element<HTMLButtonElement>("download").focus();
        return;
    }
    element("progress").textContent = `${layout.value} · Step ${position + 1} of ${steps.length}`;
    element("prompt").textContent = step.prompt;
    element("expected").textContent = step.expected;
    element("status").textContent = "Preparing sample…";
    next.disabled = true;
    current = mount(step);
}

function finish(result: "passed" | "different") {
    if (!current || !current.before() || (result === "passed" && !current.passed())) return;
    results.push(outcome(current, result));
    current.dispose();
    current = undefined;
    position++;
    showStep();
}

async function readLayoutKeys() {
    // KeyboardLayoutMap supplies labels for physical codes. Windows' active layout name is user-reported.
    const keyboard = (navigator as Navigator & { keyboard?: { getLayoutMap(): Promise<ReadonlyMap<string, string>> } })
        .keyboard;
    if (!keyboard) return;
    try {
        const keys = await keyboard.getLayoutMap();
        layoutKeys = Object.fromEntries(
            [
                "KeyQ",
                "KeyA",
                "Quote",
                "Digit6",
                "BracketLeft",
                "BracketRight",
                "Backslash",
                "Slash",
                "Period",
                "Comma"
            ].map((code) => [code, keys.get(code) ?? null])
        );
    } catch {
        /* The mapping is optional when the browser denies access. */
    }
}

setup.onsubmit = (event) => {
    event.preventDefault();
    if (steps.length) return;
    steps = keyboardSteps(layout.value);
    setup.hidden = true;
    element("results").hidden = false;
    void readLayoutKeys();
    showStep();
};
next.onclick = () => finish("passed");
element("different").onclick = () => finish("different");
element("focus-plain").onclick = () => plain.focus();
element("focus-editor").onclick = () => current?.focus();

function json() {
    const trace = current ? [...results, outcome(current, "in-progress")] : results;
    return JSON.stringify(
        {
            version: 1,
            layout: layout.value,
            layoutKeys,
            inputSource: source.value,
            userAgent: navigator.userAgent,
            devicePixelRatio,
            visualScale: visualViewport?.scale ?? null,
            steps: trace
        },
        null,
        2
    );
}
element("download").onclick = () => {
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob([json()], { type: "application/json" }));
    link.href = url;
    link.download = "keyboard-" + layout.value.toLowerCase().replaceAll(" ", "-") + ".json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
};
element("copy").onclick = async () => {
    try {
        await navigator.clipboard.writeText(json());
        element("export-status").textContent = "Trace copied.";
    } catch {
        element("export-status").textContent = "Clipboard unavailable. Use Download JSON.";
    }
};
