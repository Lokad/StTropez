import type { DocumentId } from "../../src/index.ts";
export type DemoSymbolTarget = Readonly<{ documentId: DocumentId; revision: number; from: number; to: number }>;
