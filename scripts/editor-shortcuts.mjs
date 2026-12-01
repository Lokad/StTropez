import { readFile, writeFile } from "node:fs/promises";
import { openHarness } from "./browser-harness.mjs";

const file = new URL("../docs/editor.md", import.meta.url);
const begin = "<!-- default shortcuts -->";
const end = "<!-- end default shortcuts -->";
const registry = new URL("../src/browser/command-registry.ts", import.meta.url);
const typeBegin = "// Built-in commands from the mounted controls.";
const typeEnd = "// End built-in commands.";
/** @param {URL} target @param {string} first @param {string} last @param {string[]} lines */
async function update(target, first, last, lines) {
    const source = (await readFile(target, "utf8")).replaceAll("\r\n", "\n");
    const from = source.indexOf(first);
    const to = source.indexOf(last, from);
    if (from < 0 || to < from) throw new Error(`Missing generated section in ${target.pathname}.`);
    const next = source.slice(0, from) + [first, ...lines, last].join("\n") + source.slice(to + last.length);
    if (next === source) return;
    if (!process.argv.includes("--write"))
        throw new Error(`Refresh ${target.pathname} with node scripts/editor-shortcuts.mjs --write.`);
    await writeFile(target, next);
}
const harness = await openHarness();
try {
    const { page } = harness;
    await page.addInitScript(() => {
        const value = new URL(location.href).searchParams.get("platform");
        if (value) Object.defineProperty(navigator, "platform", { value });
    });
    /** @param {string} platform */
    async function read(platform) {
        await page.goto("/controls/?platform=" + platform);
        return page.evaluate(async () => {
            const path = "/controls/app.js";
            const fixture = /** @type {typeof import("../tests/fixtures/controls/main.ts")} */ (await import(path));
            return fixture.readDefaultShortcuts();
        });
    }
    const standard = await read("Win32");
    const apple = await read("MacIntel");
    const commands = new Map([...standard, ...apple].map((row) => [row.id, row.category]));
    const standardKeys = new Map(standard.map((row) => [row.id, row.keys]));
    const appleKeys = new Map(apple.map((row) => [row.id, row.keys]));
    const lines = ["", "| Category | Command | Keys | Platform |", "| --- | --- | --- | --- |"];
    const ordered = [...commands].sort(([a, x], [b, y]) => x.localeCompare(y, "en") || a.localeCompare(b, "en"));
    for (const [id, category] of ordered) {
        const keys = standardKeys.get(id) ?? [];
        const mac = appleKeys.get(id) ?? [];
        const bindings = [
            { platform: "All", keys: keys.filter((key) => mac.includes(key)) },
            { platform: "Windows/Linux", keys: keys.filter((key) => !mac.includes(key)) },
            { platform: "Apple", keys: mac.filter((key) => !keys.includes(key)) }
        ];
        for (const binding of bindings) {
            if (!binding.keys.length) continue;
            const keys = binding.keys.map((key) => "`" + key + "`").join(", ");
            lines.push(`| ${category} | \`${id}\` | ${keys} | ${binding.platform} |`);
        }
    }
    await update(file, begin, end, [...lines, ""]);
    const ids = [...commands.keys()].filter((id) => id.includes(".")).sort();
    const declaration = ["export type BuiltinCommandId = BaseCommandId"];
    let line = "";
    for (const id of ids) {
        const member = ` | "${id}"`;
        if (line && line.length + member.length > 118) {
            declaration.push(line);
            line = "";
        }
        line = (line || "   ") + member;
    }
    await update(registry, typeBegin, typeEnd, [...declaration, line + ";"]);
    console.log(`Read default shortcuts for ${commands.size} commands.`);
} finally {
    await harness.close();
}
