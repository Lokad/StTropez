import type { IconProvider, IconTarget } from "sttropez/browser";

const shapes = ["circle", "square", "diamond", "hexagon", "shield", "pin"];
const symbols = [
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
    "star",
    "clock",
    "parking",
    "information",
    "bench"
];

// The diamond's narrow corners leave too little room for the widest drawings.
const fits = (shape: string, symbol: string) =>
    shape !== "diamond" || !["bicycle", "boat", "bench", "hotel"].includes(symbol);

export const markerIcons: IconProvider = {
    targets({ buffer }, start) {
        const line = buffer.line(buffer.lineAt(start));
        const match = /^(\s*\{\s*shape:\s*")([^"]*)(",\s*symbol:\s*")([^"]*)"/.exec(line.text);
        if (!match) return [];
        const shape = match[2]!,
            symbol = match[4]!;
        const shapeStart = line.from + match[1]!.length;
        const symbolStart = shapeStart + shape.length + match[3]!.length;
        const valid = shapes.includes(shape) && symbols.includes(symbol) && fits(shape, symbol);
        const current = valid ? shape + ":" + symbol : undefined;
        function field(
            from: number,
            value: string,
            names: string[],
            key: (name: string) => string,
            allowed: (name: string) => boolean
        ): IconTarget {
            return {
                from,
                to: from + value.length,
                current,
                choices: () =>
                    names.filter(allowed).map((text) => ({
                        key: key(text),
                        label: text[0]!.toUpperCase() + text.slice(1),
                        text
                    }))
            };
        }
        const targets: IconTarget[] = [];
        if (symbols.includes(symbol))
            targets.push(
                field(
                    shapeStart,
                    shape,
                    shapes,
                    (s) => s + ":" + symbol,
                    (s) => fits(s, symbol)
                )
            );
        if (shapes.includes(shape))
            targets.push(
                field(
                    symbolStart,
                    symbol,
                    symbols,
                    (s) => shape + ":" + s,
                    (s) => fits(shape, s)
                )
            );
        return targets;
    },
    async draw(key, canvas, signal) {
        const { drawMarker } = await import("./marker-art.js");
        if (!signal.aborted) drawMarker(key, canvas);
    }
};
