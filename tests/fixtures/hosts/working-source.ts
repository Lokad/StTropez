import type { Workspace } from "../../../src/index.ts";

export function createWorkingSource(
    workspace: Workspace,
    name: string,
    title: string,
    loaded: { text: string; serverVersion?: string | null },
    scope = "host-fixture"
) {
    const uri = `host+fixture:${encodeURIComponent(scope)}/${encodeURIComponent(name)}`;
    return workspace.createTextResource({
        title,
        key: { scope, resource: name, variant: "working" },
        ...loaded,
        uri,
        languageId: "fixture"
    });
}
