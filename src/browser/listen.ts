type Events = HTMLElementEventMap & DocumentEventMap & WindowEventMap;

/** Register DOM listeners that end together when the owner aborts. */
export function listenUntil(signal: AbortSignal) {
    const defaults = { signal };
    return <K extends string>(
        target: EventTarget | null | undefined,
        type: K,
        listener: (event: K extends keyof Events ? Events[K] : Event) => void,
        options?: Omit<AddEventListenerOptions, "signal">
    ) => {
        target?.addEventListener(type, listener as EventListener, options ? { ...options, signal } : defaults);
    };
}

/** Keep native popup input from reaching the surrounding editor. */
export function stopPopupPropagation(element: HTMLElement, listen: ReturnType<typeof listenUntil>): void {
    for (const type of [
        "keydown",
        "pointerdown",
        "pointermove",
        "dblclick",
        "wheel",
        "dragstart",
        "dragenter",
        "dragover",
        "drop"
    ]) {
        listen(element, type, (event) => event.stopPropagation());
    }
}

/** Run a cleanup once when its signal aborts. */
export function onAbort(signal: AbortSignal | undefined, cleanup: () => void): void {
    signal?.addEventListener("abort", cleanup, { once: true });
}

export function pointerPress<T>(event: PointerEvent, target: T) {
    return { target, id: event.pointerId, x: event.clientX, y: event.clientY };
}

export function withinClickDistance(event: PointerEvent, press: { x: number; y: number }): boolean {
    return Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 4;
}

/** Consume a plain primary click only if both ends hit the same inline preview. */
export function listenForPreview<T>(
    element: HTMLElement,
    signal: AbortSignal,
    hit: (event: PointerEvent) => T | undefined,
    activate: (target: T) => void
) {
    let press: ReturnType<typeof pointerPress<T>> | undefined;
    const options = { capture: true, signal };
    function consume(event: PointerEvent) {
        event.preventDefault();
        event.stopPropagation();
    }
    element.addEventListener(
        "pointerdown",
        (event) => {
            press = undefined;
            if (
                !event.isPrimary ||
                event.button !== 0 ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey ||
                event.altKey
            )
                return;
            const item = hit(event);
            if (!item) return;
            press = pointerPress(event, item);
            consume(event);
        },
        options
    );
    element.addEventListener(
        "pointerup",
        (event) => {
            const down = press;
            press = undefined;
            if (!down || event.pointerId !== down.id || hit(event) !== down.target || !withinClickDistance(event, down))
                return;
            consume(event);
            activate(down.target);
        },
        options
    );
    element.addEventListener(
        "pointercancel",
        () => {
            press = undefined;
        },
        options
    );
}
