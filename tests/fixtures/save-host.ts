import assert from "node:assert/strict";
import { Workspace, type SaveReceipt, type SaveResponse, type SaveSubmission } from "../../src/index.ts";

export function requireCapture<T>(result: { status: "done"; value: T } | { status: "stale" | "refused" }): T {
    assert.equal(result.status, "done");
    return result.value;
}

type SavePort = Readonly<{ save: (submission: SaveSubmission) => Promise<SaveResponse> }>;
type SaveOutcome = Readonly<
    { kind: "saved"; receipt: SaveReceipt } | { kind: "conflict"; serverVersion: string } | { kind: "failed" }
>;

/** Test a host that reports storage errors and submits the captured write on its next turn. */
export class SaveHost {
    private readonly onError: (error: unknown) => void;
    constructor(onError: (error: unknown) => void = () => {}) {
        this.onError = onError;
    }
    async save(capture: ReturnType<Workspace["captureSave"]>, port: SavePort): Promise<SaveOutcome> {
        await Promise.resolve();
        try {
            return await requireCapture(capture).run((submission) => port.save(submission));
        } catch (error) {
            try {
                this.onError(error);
            } catch {
                /* Reporting cannot prevent recovery. */
            }
            return { kind: "failed" };
        }
    }
}

export function savedSource() {
    const workspace = new Workspace(),
        source = workspace.createTextResource({
            title: "Source",
            key: { scope: "review", resource: "source", variant: "working" },
            text: "base",
            serverVersion: "v0"
        });
    const edit = (text: string) => {
        const current = workspace.document(source.documentId);
        return workspace.edit({
            documentId: current.documentId,
            expectedRevision: current.revision,
            origin: "human",
            edits: [{ from: 0, to: current.buffer.length, insert: text }]
        });
    };
    return { workspace, source, edit };
}
