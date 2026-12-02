import type { Locator, Page } from "@playwright/test";

export function copySelection(reader: Locator) {
    return reader.evaluate((node) => {
        const event = new ClipboardEvent("copy", {
            clipboardData: new DataTransfer(),
            bubbles: true,
            cancelable: true
        });
        node.dispatchEvent(event);
        return event.defaultPrevented ? event.clipboardData!.getData("text/plain") : null;
    });
}

export async function holdRegexReply(page: Page, operation: "regex-matches" | "regex-edits" = "regex-matches") {
    type Probe = { pending: (() => void)[]; holding: boolean };
    type ProbeWindow = typeof window & { regexProbe: Probe };
    await page.addInitScript((operation) => {
        const probe: Probe = { pending: [], holding: true };
        Object.assign(window, { regexProbe: probe });
        window.Worker = class extends Worker {
            constructor(url: string | URL, options?: WorkerOptions) {
                super(url, options);
                if (new URL(url, document.baseURI).pathname.endsWith("/regex-worker.js"))
                    this.addEventListener(
                        "message",
                        (event) => {
                            if (!probe.holding || event.data?.operation !== operation) return;
                            event.stopImmediatePropagation();
                            probe.pending.push(() =>
                                this.dispatchEvent(new MessageEvent("message", { data: event.data }))
                            );
                        },
                        { capture: true }
                    );
            }
        };
    }, operation);
    return {
        waiting: () => page.evaluate(() => (window as ProbeWindow).regexProbe.pending.length),
        setHolding: (hold: boolean) =>
            page.evaluate((hold) => {
                (window as ProbeWindow).regexProbe.holding = hold;
            }, hold),
        release: () =>
            page.evaluate(() => {
                const probe = (window as ProbeWindow).regexProbe;
                probe.holding = false;
                for (const deliver of probe.pending.splice(0)) deliver();
            })
    };
}
