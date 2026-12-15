import type { IconChoice, IconCatalog, IconTarget } from "../icon-picker/index.ts";

const shapes = ["circle", "square", "diamond", "hexagon", "shield", "pin"];
const symbols = [
    "star",
    "bicycle",
    "train",
    "bus",
    "car",
    "airplane",
    "boat",
    "cafe",
    "restaurant",
    "hotel",
    "shop",
    "museum",
    "camera",
    "mountain",
    "tree",
    "tent",
    "sun",
    "moon",
    "water",
    "home",
    "hospital",
    "library",
    "music",
    "ticket",
    "flag",
    "heart",
    "clock",
    "parking",
    "information",
    "bench"
];

// The diamond's narrow corners leave too little room for the widest drawings.
const fits = (shape: string, symbol: string) =>
    shape !== "diamond" || !["bicycle", "boat", "bench", "hotel"].includes(symbol);

const key = (shape: string, symbol: string) =>
    shapes.includes(shape) && symbols.includes(symbol) && fits(shape, symbol) ? shape + ":" + symbol : undefined;

type Spelling = (shape: string, symbol: string) => string;
function options(part: "shape" | "symbol", companion: string, spell: Spelling): IconChoice[] {
    const choices: IconChoice[] = [];
    for (const name of part === "shape" ? shapes : symbols) {
        const shape = part === "shape" ? name : companion;
        const symbol = part === "symbol" ? name : companion;
        if (fits(shape, symbol))
            choices.push({
                key: shape + ":" + symbol,
                label: name[0]!.toUpperCase() + name.slice(1),
                text: spell(shape, symbol)
            });
    }
    return choices;
}

function combination(from: number, to: number, current: string | undefined, spell: Spelling): IconTarget {
    return {
        from,
        to,
        previewKey: current,
        choices: () => ({
            parts: [
                { label: "Shape", choices: (selected) => options("shape", selected?.split(":")[1] ?? "star", spell) },
                {
                    label: "Symbol",
                    choices: (selected) => options("symbol", selected?.split(":")[0] ?? "circle", spell)
                }
            ]
        })
    };
}

// All visible markers can ask for artwork before the first import resolves.
let artwork: Promise<typeof import("./marker-art.js")> | undefined;

export const markerIcons: IconCatalog = {
    targets({ buffer }, start, end) {
        const line = buffer.line(buffer.lineAt(start));
        const text = line.text;
        const single = /^(\s*(?:(?:let|const)\s+)?marker\s*=\s*")([^"]*)"/.exec(text);
        if (single) {
            const from = line.from + single[1]!.length;
            const value = single[2]!;
            const parts = value.split("/");
            const current = parts.length === 2 ? key(parts[0]!, parts[1]!) : undefined;
            return [combination(from, from + value.length, current, (shape, symbol) => shape + "/" + symbol)];
        }
        const match = /^(\s*\{\s*shape:\s*")([^"]*)(",\s*symbol:\s*")([^"]*)"/.exec(text);
        if (!match) return [];
        const shape = match[2]!,
            symbol = match[4]!;
        const shapeStart = line.from + match[1]!.length;
        const shapeEnd = shapeStart + shape.length;
        const separator = match[3]!;
        const symbolStart = shapeEnd + separator.length,
            symbolEnd = symbolStart + symbol.length;
        if (!shapes.includes(shape) && !symbols.includes(symbol)) {
            if (start === end && start > shapeEnd && start < symbolStart) return [];
            return [combination(shapeStart, symbolEnd, undefined, (shape, symbol) => shape + separator + symbol)];
        }
        const current = key(shape, symbol);
        const targets: IconTarget[] = [];
        if (symbols.includes(symbol))
            targets.push({
                from: shapeStart,
                to: shapeEnd,
                previewKey: current,
                choices: () => options("shape", symbol, (shape) => shape)
            });
        if (shapes.includes(shape))
            targets.push({
                from: symbolStart,
                to: symbolEnd,
                previewKey: current,
                choices: () => options("symbol", shape, (_, symbol) => symbol)
            });
        return targets;
    },
    async draw(key, canvas, signal) {
        const { drawMarker } = await (artwork ??= import("./marker-art.js"));
        if (!signal.aborted) drawMarker(key, canvas);
    }
};
