import type { LoadedResource, Workspace } from "../../../src/index.ts";

export function createWorkingSource(workspace: Workspace, name: string, title: string, loaded?: LoadedResource, scope = "host-fixture") {
    const uri = `host+fixture:${encodeURIComponent(scope)}/${encodeURIComponent(name)}`;
    return workspace.createTextResource({
        title,
        key: { scope, resource: name, variant: "working" },
        ...(loaded && { text: loaded.value, serverVersion: loaded.serverVersion }),
        uri,
        languageId: "fixture",
    });
}
