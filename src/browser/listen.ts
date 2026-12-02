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
