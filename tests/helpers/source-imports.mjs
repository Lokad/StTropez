import { registerHooks } from "node:module";
import { libraryModules } from "../../scripts/library-entries.mjs";

// During source tests, examples and their fixtures must share the same Workspace and TextBuffer classes.
const entries = new Map(
    libraryModules.map((entry) => [entry.specifier, new URL("../../" + entry.source, import.meta.url).href])
);
registerHooks({
    resolve(specifier, context, next) {
        const url = entries.get(specifier);
        return url ? { url, shortCircuit: true } : next(specifier, context);
    }
});
