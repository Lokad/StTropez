// Original paths in a 64-unit marker and a 24-unit symbol coordinate system.
const backgrounds: Record<string, [string, string, number, number]> = {
    circle: ["#096dbe", "M32 2A30 30 0 1 1 32 62A30 30 0 1 1 32 2", 32, 1.8],
    square: ["#007a68", "M13 3H51Q61 3 61 13V51Q61 61 51 61H13Q3 61 3 51V13Q3 3 13 3", 32, 1.95],
    diamond: ["#ae4a06", "M32 0L64 32L32 64L0 32Z", 32, 1.46],
    hexagon: ["#8042b6", "M17 5H47L63 32L47 59H17L1 32Z", 32, 1.8],
    shield: ["#314c92", "M32 1L59 10V27Q59 50 32 63Q5 50 5 27V10Z", 29, 1.72],
    pin: ["#bf2850", "M32 63Q6 42 6 27A26 26 0 0 1 58 27Q58 42 32 63", 27, 1.65]
};
const paths: Record<string, string> = {
    bicycle: "M5 12a4 4 0 1 0 .01 0M19 12a4 4 0 1 0 .01 0M5 16l4-8h7l-4 8H5m7 0L8 5H6m1 0h3m9 11L15 4h3",
    train: "M5 4Q12 1 19 4V17H5ZM5 11H19M12 4V11M8 14h.1M16 14h.1M9 17l-4 5m10-5 4 5M8 20h8",
    bus: "M5 18V5Q5 3 7 3H17Q19 3 19 5V18ZM5 7H19M5 13H19M8 15.5h.1M16 15.5h.1M7 18v3M17 18v3M2 9v3M22 9v3",
    car: "M3 17V11L6 5H18L21 11V17ZM3 11H21M6 14h2M16 14h2M5 17v3M19 17v3",
    airplane: "M3 11l7-3V4q2-4 4 0v4l7 3v3l-7-2v5l3 2v2l-5-1-5 1v-2l3-2v-5l-7 2Z",
    boat: "M2 14l10-4 10 4-4 6H6ZM6 12V6H18V12M12 6V3M12 10v10",
    cafe: "M4 8H17V14Q17 19 11 19H10Q4 19 4 14ZM17 9H19Q24 12 19 15H17M3 21H19M8 5V3M13 5V2",
    restaurant: "M4 3V9Q7 13 10 9V3M7 3V21M18 21V3Q13 6 14 13H18",
    hotel: "M2 5V20M2 16H22V20M2 13H22Q22 8 17 8H11V13M6 7a2 2 0 1 0 .01 0",
    shop: "M3 10L5 4H19L21 10Q18 14 15 10Q12 14 9 10Q6 14 3 10M5 12V20H19V12M10 20v-5h4v5",
    museum: "M2 9L12 3 22 9ZM5 12V18M10 12V18M14 12V18M19 12V18M3 21H21",
    camera: "M3 8H7L9 5H15L17 8H21V19H3ZM12 10a3.5 3.5 0 1 0 .01 0",
    mountain: "M2 19L10 4 18 19ZM14 11L17 7 22 19H18M7 10l3 2 3-2",
    tree: "M12 2L5 11H8L3 17H21L16 11H19ZM12 17V22",
    tent: "M2 20L14 3M22 20L10 3M2 20H22M8 20l4-7 4 7",
    sun: "M12 7a5 5 0 1 0 .01 0M12 2V4M12 20V22M2 12H4M20 12H22M5 5l1 1M18 18l1 1M5 19l1-1M18 6l1-1",
    moon: "M11 3A9 9 0 1 0 21 14Q10 17 11 3Z",
    water: "M12 2Q5 10 5 14A7 7 0 0 0 19 14Q19 10 12 2ZM9 14q0 3 3 3",
    home: "M2 11L12 3 22 11M5 9V21H10V14H14V21H19V9",
    hospital: "M9 3H15V9H21V15H15V21H9V15H3V9H9Z",
    library: "M3 5Q8 4 12 7Q16 4 21 5V18Q16 17 12 20Q8 17 3 18ZM12 7V20",
    music: "M9 17V6L19 3V14M9 10L19 7M9 17a3 3 0 1 0 0 .01M19 14a3 3 0 1 0 0 .01",
    ticket: "M3 5H21V9A3 3 0 0 0 21 15V19H3V15A3 3 0 0 0 3 9ZM14 5V7M14 11V13M14 17V19",
    flag: "M5 22V4Q9 2 13 4T21 4V14Q17 16 13 14T5 14",
    heart: "M12 21L4 13C-2 6 7 0 12 7C17 0 26 6 20 13Z",
    star: "M12 2L15 9H22L17 14L18 21L12 17L6 21L7 14L2 9H9Z",
    clock: "M12 3a9 9 0 1 0 .01 0M12 6V12L16 15",
    parking: "M8 21V3H14A5 5 0 1 1 14 13H8",
    information: "M12 3a9 9 0 1 0 .01 0M12 7h.1M10 11h2v6m-2 0h4",
    bench: "M4 6H20V11H4ZM2 15H22M5 15V20M19 15V20M8 11V15M16 11V15"
};

const cache = new Map<string, Path2D>();
function path(data: string) {
    let item = cache.get(data);
    if (!item) cache.set(data, (item = new Path2D(data)));
    return item;
}

export function drawMarker(key: string, canvas: HTMLCanvasElement) {
    const [shape, symbol] = key.split(":");
    const [color, background, y, scale] = backgrounds[shape!]!;
    const context = canvas.getContext("2d")!;
    context.fillStyle = color;
    context.fill(path(background));
    context.translate(32, y);
    context.scale(scale, scale);
    context.translate(-12, -12);
    context.lineCap = context.lineJoin = "round";
    context.lineWidth = 1.85;
    context.strokeStyle = "white";
    context.stroke(path(paths[symbol!]!));
}
