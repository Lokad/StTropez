import { createRpcTransportPair, type RpcTransport } from "../../src/protocol/json-rpc.ts";

export function channel() {
    const pair = createRpcTransportPair(queueMicrotask);
    type Packet = { method?: string; params?: unknown; error?: { code: number } };
    const messages: [Packet[], Packet[]] = [[], []];
    const active = new Set<RpcTransport>();
    function observe(port: RpcTransport, sent: Packet[]): RpcTransport {
        return {
            send(frame) {
                sent.push(JSON.parse(frame));
                port.send(frame);
            },
            subscribe(listener) {
                const stop = port.subscribe(listener);
                active.add(port);
                return () => {
                    stop();
                    active.delete(port);
                };
            },
            dispose() {
                try {
                    port.dispose();
                } finally {
                    active.clear();
                }
            }
        };
    }
    return {
        left: observe(pair.client, messages[0]),
        right: observe(pair.server, messages[1]),
        messages,
        listeners: () => active.size
    };
}
