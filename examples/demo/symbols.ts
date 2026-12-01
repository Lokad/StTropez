import type { DocumentId } from "../../src/index.ts";
import type { EditorLanguageOptions, NavigationOrigin, TextEditor } from "../../src/browser/index.ts";
import type { DemoProject } from "./project.ts";
import type { CleanupScope } from "../shared/cleanup-scope.ts";
export type DemoSymbolTarget = Readonly<{ documentId: DocumentId; revision: number; from: number; to: number }>;

/** Host presentation around validated public results. Navigation may replace this editor view. */
export function demoSymbolOptions(
    scope: CleanupScope,
    project: DemoProject,
    editor: TextEditor,
    open: (target: DemoSymbolTarget, origin: NavigationOrigin) => void,
    notice: (message: string, signal: AbortSignal) => void
) {
    const fileAt = (documentId: string) => project.files.find((file) => file.resource.id === documentId);
    const events = new AbortController();
    scope.defer(() => events.abort());
    return {
        navigation: {
            control: {
                capture(_kind, offset) {
                    const origin = project.navigation.capture(editor, offset);
                    if (!origin) return;
                    return (at) => {
                        const file = fileAt(at.document.documentId);
                        if (file)
                            open(
                                {
                                    documentId: file.resource.id,
                                    revision: at.document.revision,
                                    from: at.from,
                                    to: at.from
                                },
                                origin
                            );
                    };
                }
            }
        },
        rename: { control: { onNotice: (message) => notice(message, events.signal) } }
    } satisfies EditorLanguageOptions;
}
