import type { IconChoice, IconPart } from "./index.js";

function controlButton(parent: HTMLElement, label: string, action?: () => void) {
    const button = parent.ownerDocument.createElement("button");
    button.type = "button";
    button.textContent = label;
    if (action) button.onclick = action;
    parent.append(button);
    return button;
}

const size = 56;
type Preview = { canvas: HTMLCanvasElement; dispose: () => void };
type Tile = { button: HTMLButtonElement; dispose: () => void };

interface GridOptions {
    choices: readonly IconChoice[];
    parts: readonly IconPart[];
    current: string | undefined;
    readOnly: boolean;
    preview: (key: string) => Preview;
    finish: (choice?: IconChoice) => void;
}

/** Keep the search field focused while the author browses a window of fixed-size tiles. */
export function iconGrid(panel: HTMLElement, options: GridOptions) {
    const { parts, current, readOnly, preview, finish } = options;
    let choices = options.choices;
    const doc = panel.ownerDocument;
    const input = doc.createElement("input");
    input.type = "search";
    input.placeholder = "Search icons";
    input.setAttribute("aria-label", input.placeholder);
    const list = doc.createElement("div");
    list.className = "icon-grid";
    const track = doc.createElement("div");
    list.append(track);
    list.tabIndex = -1;
    const footer = doc.createElement("div");
    footer.className = "icon-actions";
    const selection = doc.createElement("span");
    selection.setAttribute("aria-live", "polite");
    footer.append(selection);
    controlButton(footer, readOnly ? "Close" : "Cancel", () => finish());
    const apply = readOnly ? undefined : controlButton(footer, "Apply", confirm);
    panel.append(input, list, footer);

    const tiles = new Map<string, Tile>();
    let selectedKey = current;
    let filtered = choices;
    const selectedIndex = () =>
        Math.max(
            0,
            choices.findIndex((item) => item.key === selectedKey)
        );
    let selected = selectedIndex();
    let columns = 6;
    function fitRows() {
        list.style.height = Math.min(4, Math.max(1, Math.ceil(choices.length / columns))) * size + "px";
    }
    fitRows();
    let closed = false;

    if (parts.length > 1) {
        const bar = doc.createElement("div");
        bar.className = "icon-parts";
        panel.insertBefore(bar, list);
        let active = parts[0]!;
        const buttons = parts.map((part) => {
            const button = controlButton(bar, part.label, () => {
                if (closed) return;
                if (part !== active) {
                    try {
                        choices = part.choices(selectedKey);
                    } catch (error) {
                        reportError(error);
                        return;
                    }
                    if (closed) return;
                    active = part;
                    buttons.forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
                    input.value = "";
                    filtered = choices;
                    selected = selectedIndex();
                    list.scrollTop = 0;
                    layout();
                }
                input.focus({ preventScroll: true });
            });
            button.setAttribute("aria-pressed", String(part === active));
            return button;
        });
    }

    function confirm() {
        const item = filtered[selected];
        if (!readOnly && item) finish(item);
    }
    function tile(item: IconChoice) {
        const { canvas, dispose } = preview(item.key);
        const button = controlButton(track, "");
        button.tabIndex = -1;
        if (item.key === current) button.setAttribute("aria-current", "true");
        button.append(canvas);
        button.onmousedown = (event) => event.preventDefault();
        button.onclick = () => {
            if (tiles.get(item.key)?.button !== button) return;
            input.focus({ preventScroll: true });
            select(Number(button.dataset.index));
        };
        return { button, dispose };
    }

    function paint() {
        if (closed) return;
        const top = list.scrollTop;
        const start = Math.max(0, Math.floor(top / size) - 1) * columns;
        const end = Math.min(filtered.length, (Math.ceil((top + list.clientHeight) / size) + 1) * columns);
        const keep = new Set<string>();
        for (let i = start; i < end; i++) {
            const item = filtered[i]!;
            keep.add(item.key);
            const cell = tiles.get(item.key) ?? tile(item);
            tiles.set(item.key, cell);
            const { button } = cell;
            // The same whole icon can have a different name under another part.
            if (button.title !== item.label) {
                button.title = item.label;
                button.setAttribute("aria-label", item.label);
            }
            button.dataset.index = String(i);
            button.setAttribute("aria-pressed", String(i === selected));
            button.style.top = Math.floor(i / columns) * size + "px";
            button.style.left = ((i % columns) * 100) / columns + "%";
            button.style.width = 100 / columns + "%";
        }
        for (const [key, cell] of tiles) {
            if (keep.has(key)) continue;
            tiles.delete(key);
            cell.button.remove();
            cell.dispose();
        }
    }

    function select(index: number) {
        selected = Math.max(0, Math.min(filtered.length - 1, index));
        const active = filtered[selected];
        if (active) selectedKey = active.key;
        selection.textContent = active
            ? active.label + " · " + (selected + 1) + " of " + filtered.length
            : "No matching icons";
        selection.title = selection.textContent;
        if (apply) apply.disabled = !active;
        const top = Math.floor(selected / columns) * size;
        if (top < list.scrollTop) list.scrollTop = top;
        else if (top + size > list.scrollTop + list.clientHeight) list.scrollTop = top + size - list.clientHeight;
        paint();
    }
    function layout() {
        if (closed || !list.clientHeight) return;
        columns = Math.max(1, Math.floor(list.clientWidth / size));
        fitRows();
        track.style.height = Math.ceil(filtered.length / columns) * size + "px";
        select(selected);
    }
    const resize = new doc.defaultView!.ResizeObserver(layout);
    resize.observe(list);
    list.onscroll = paint;
    input.oninput = () => {
        const query = input.value.trim().toLowerCase();
        filtered = query ? choices.filter((item) => item.label.toLowerCase().includes(query)) : choices;
        selected = 0;
        layout();
    };
    panel.onkeydown = (event) => {
        if (
            event.defaultPrevented ||
            event.isComposing ||
            event.keyCode === 229 ||
            event.getModifierState("AltGraph") ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
        )
            return;
        const { key } = event;
        if (event.target !== input) return;
        if (key === "Enter") confirm();
        else {
            const page = Math.max(1, Math.floor(list.clientHeight / size)) * columns;
            const moves: Record<string, number> = {
                ArrowLeft: selected - 1,
                ArrowRight: selected + 1,
                ArrowUp: selected - columns,
                ArrowDown: selected + columns,
                PageUp: selected - page,
                PageDown: selected + page,
                Home: 0,
                End: filtered.length - 1
            };
            if (!Object.hasOwn(moves, key)) return;
            select(moves[key]!);
        }
        event.preventDefault();
    };
    return {
        input,
        dispose() {
            closed = true;
            resize.disconnect();
            for (const cell of tiles.values()) cell.dispose();
            tiles.clear();
        }
    };
}
