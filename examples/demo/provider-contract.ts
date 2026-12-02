import type { RpcTransport } from "sttropez/protocol";

/** Example host bootstrap; never part of the shipped editor package. */
export type DemoProvider = Readonly<{
    rootUri: string;
    documents: Readonly<Record<string, Readonly<{ uri: string; path: string }>>>;
    connect: (signal: AbortSignal) => Promise<RpcTransport>;
    close: () => Promise<void>;
}>;
export type DemoProviderFactory = (
    sample: string,
    signal: AbortSignal,
    names: readonly string[],
    backing?: Readonly<Record<string, string>>
) => Promise<DemoProvider>;
