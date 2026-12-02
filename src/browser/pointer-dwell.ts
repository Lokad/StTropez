import { listenUntil, onAbort } from "./listen.ts";
import type { DocumentId } from "../core/workspace.ts";
import type { Affinity } from "../core/positions.ts";
import { clientBox } from "./dom-coordinates.ts";
import type { TextEditor } from "./text-editor.ts";

export type PointerDwellPosition = Readonly<{
    documentId: DocumentId;
    revision: number;
    offset: number;
    affinity: Affinity;
}>;
export type PointerDwellOptions = Readonly<{ enabled?: () => boolean; onMiss?: () => void }>;
export type PointerDwell = Readonly<{ isPending: () => boolean; cancel: () => void; dispose: () => void }>;

/** Observe a stationary pointer over this editor's painted text without changing selection or focus. */
export function observePointerDwell(
    editor: TextEditor,
    listener: (position: PointerDwellPosition) => void,
    options: PointerDwellOptions = {}
): PointerDwell {
    const { element, view, viewport } = editor,
        win = element.ownerDocument.defaultView!;
    if (editor.signal.aborted) throw new Error("Pointer dwell needs a live editor.");
    const events = new AbortController(),
        signal = events.signal;
    const listen = listenUntil(signal);
    let timer: number | undefined, last: PointerDwellPosition | undefined;
    let pointerX = NaN,
        pointerY = NaN;
    function moved({ clientX, clientY }: PointerEvent): boolean {
        const changed = pointerX !== clientX || pointerY !== clientY;
        pointerX = clientX;
        pointerY = clientY;
        return changed;
    }
    let pending:
        | {
              x: number;
              y: number;
              offset?: number;
              revision: number;
              folds: number;
              alignment: number | null;
              scrolled: boolean;
          }
        | undefined;
    let frame: number | undefined;
    function cancel(): void {
        if (frame !== undefined) win.cancelAnimationFrame(frame);
        frame = undefined;
        win.clearTimeout(timer);
        timer = undefined;
        pending = undefined;
        last = undefined;
    }
    function hit(x: number, y: number) {
        const state = viewport.getSnapshot(),
            box = clientBox(viewport.element, viewport.settings().minimap, state.gutterWidth);
        if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) return;
        const point = viewport.hitTest(x, y);
        if (
            point &&
            !point.padding &&
            Math.abs(point.left - x) <= state.columnWidth * box.zoom * 1.5 &&
            Math.abs(point.top + point.height / 2 - y) <= point.height
        )
            return point;
    }
    listen(element, "pointermove", (event) => {
        const changed = moved(event);
        if (options.enabled?.() === false) {
            cancel();
            return;
        }
        if (
            event.buttons ||
            event.pointerType === "touch" ||
            event.ctrlKey ||
            event.metaKey ||
            editor.getSnapshot().input === "composing"
        ) {
            cancel();
            options.onMiss?.();
            return;
        }
        // A repaint under a stationary pointer can dispatch another move at the same coordinates.
        if (!changed) return;
        const x = event.clientX,
            y = event.clientY,
            paint = viewport.activity();
        const revision = view.getSnapshot().revision,
            folds = view.folding.getSnapshot().generation,
            alignment = paint.alignmentId;
        if (frame !== undefined) win.cancelAnimationFrame(frame);
        frame = win.requestAnimationFrame(() => {
            frame = undefined;
            const current = viewport.activity();
            if (
                view.getSnapshot().revision !== revision ||
                view.folding.getSnapshot().generation !== folds ||
                current.alignmentId !== alignment ||
                options.enabled?.() === false
            ) {
                cancel();
                return;
            }
            inspect(x, y, revision, folds, alignment, current.pending);
        });
    });
    function inspect(
        x: number,
        y: number,
        revision: number,
        folds: number,
        alignment: number | null,
        settling: boolean
    ): void {
        const point = settling ? undefined : hit(x, y);
        if (!settling && (!point || point.revision !== revision)) {
            cancel();
            options.onMiss?.();
            return;
        }
        if (
            last &&
            point &&
            last.revision === revision &&
            last.offset === point.offset &&
            last.affinity === point.affinity
        )
            return;
        if (
            pending &&
            pending.revision === revision &&
            pending.folds === folds &&
            pending.alignment === alignment &&
            (point ? pending.offset === point.offset : pending.x === x && pending.y === y)
        ) {
            pending.x = x;
            pending.y = y;
            return;
        }
        cancel();
        const target = (pending = {
            x,
            y,
            revision,
            folds,
            alignment,
            ...(point && { offset: point.offset }),
            scrolled: false
        });
        timer = win.setTimeout(() => {
            timer = undefined;
            pending = undefined;
            const settled = viewport.activity();
            if (
                frame !== undefined ||
                settled.pending ||
                settled.revision !== revision ||
                settled.foldGeneration !== folds ||
                settled.alignmentId !== alignment ||
                view.getSnapshot().revision !== revision ||
                options.enabled?.() === false ||
                editor.getSnapshot().input === "composing"
            )
                return;
            const point = hit(target.x, target.y);
            if (
                !point ||
                point.revision !== revision ||
                ((target.offset !== undefined || target.scrolled) && point.offset !== target.offset)
            )
                return;
            last = Object.freeze({
                documentId: view.documentId,
                revision,
                offset: point.offset,
                affinity: point.affinity
            });
            listener(last);
        }, 300);
    }
    for (const type of ["pointerdown", "pointerleave"] as const)
        listen(element, type, (event) => {
            moved(event);
            cancel();
        });
    for (const type of ["pointercancel", "compositionstart", "beforeinput"]) listen(element, type, cancel);
    listen(
        win,
        "scroll",
        (event) => {
            const target = event.target;
            if (
                target === win ||
                (target instanceof win.Node && (element.contains(target) || target.contains(element)))
            ) {
                if (frame !== undefined) cancel();
                if (pending) pending.scrolled = true;
                last = undefined;
            }
        },
        { capture: true, passive: true }
    );
    listen(win, "keydown", cancel, { capture: true });
    listen(win, "blur", cancel);
    listen(win, "resize", cancel);
    function dispose(): void {
        cancel();
        events.abort();
        editor.signal.removeEventListener("abort", dispose);
    }
    onAbort(editor.signal, dispose);
    return Object.freeze({ isPending: () => frame !== undefined || timer !== undefined, cancel, dispose });
}
