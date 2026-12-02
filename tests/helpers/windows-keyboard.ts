import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { SampleState } from "../../examples/demo/keyboard-steps.ts";

type RecordedEvent = Pick<
    KeyboardEventInit,
    "key" | "code" | "location" | "keyCode" | "repeat" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing"
> &
    Pick<InputEventInit, "data" | "inputType"> & {
        type: string;
        target: "plain" | "editor";
        altGraph?: boolean;
    };

export type WindowsKeyboardTrace = {
    layout: string;
    steps: {
        id: string;
        after: SampleState;
        events: RecordedEvent[];
    }[];
};

export function windowsKeyboardTraces() {
    const root = new URL("../fixtures/windows-keyboard/", import.meta.url);
    const names = ["chrome", "edge", "firefox"].flatMap((browser) =>
        ["fr", "us", "intl"].map((layout) => `${browser}-${layout}.json.gz`)
    );
    return names.map((name) => {
        const json = gunzipSync(readFileSync(new URL(name, root))).toString("utf8");
        return { name, trace: JSON.parse(json) as WindowsKeyboardTrace };
    });
}
