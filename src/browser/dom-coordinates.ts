export function onPaintedSelection(root: HTMLElement, target: EventTarget | null): boolean {
    return (
        target instanceof root.ownerDocument.defaultView!.Element &&
        !!target.closest(".st-viewport-selected, .st-selection-run")
    );
}

/** Resolve at hit time because hosts can move a mounted editor between trees. */
export function hitTestRoot(element: Element): DocumentOrShadowRoot {
    return element.isConnected ? (element.getRootNode() as Document | ShadowRoot) : element.ownerDocument;
}

function parent(element: Element): Element | null {
    const root = element.getRootNode();
    return element.parentElement ?? ("host" in root ? (root as ShadowRoot).host : null);
}

/** Watch inherited host styles without observing row painting or other editors' subtrees. */
export function watchViewportStyle(element: HTMLElement, invalidate: () => void) {
    const ancestors = new Set<Node>();
    const scheme = element.ownerDocument.defaultView!.matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", invalidate);
    const observer = new MutationObserver((records) => {
        if (records.some((change) => Array.from(change.removedNodes).some((node) => ancestors.has(node)))) refresh();
        else if (!records.some((change) => change.type === "attributes")) return;
        invalidate();
    });
    function refresh() {
        observer.disconnect();
        ancestors.clear();
        for (let node: Element | null = element; node; node = parent(node)) {
            ancestors.add(node);
            observer.observe(node, { attributes: true, childList: node !== element });
        }
    }
    refresh();
    return {
        refresh,
        dispose() {
            observer.disconnect();
            scheme.removeEventListener("change", invalidate);
        }
    };
}

/** CSS zoom scales client rectangles, while scrolling and inline styles keep local CSS units. */
export function cssZoom(element: Element): number {
    const value = element.currentCSSZoom;
    if (Number.isFinite(value) && value > 0) return value;
    // Older engines can implement zoom before exposing its effective value.
    let result = 1;
    for (let ancestor: Element | null = element; ancestor; ancestor = parent(ancestor)) {
        result *= parseFloat(element.ownerDocument.defaultView!.getComputedStyle(ancestor).zoom) || 1;
    }
    return result;
}

export function minimapWidth(clientWidth: number): number {
    return Math.min(112, Math.floor(clientWidth * 0.18));
}

export function clientBox(element: HTMLElement, minimap = false, gutter = 0) {
    const zoom = cssZoom(element),
        rectangle = element.getBoundingClientRect();
    const left = rectangle.left + element.clientLeft * zoom,
        top = rectangle.top + element.clientTop * zoom;
    const width = element.clientWidth;
    return {
        left: left + gutter * zoom,
        top,
        right: left + (minimap ? width - minimapWidth(width) : width) * zoom,
        bottom: top + element.clientHeight * zoom,
        zoom
    };
}
