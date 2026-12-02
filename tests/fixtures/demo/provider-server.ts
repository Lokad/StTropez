import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { StreamMessageReader, StreamMessageWriter, type Message } from "vscode-languageserver-protocol/node.js";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";

const executable = fileURLToPath(
    new URL("lib/cli.mjs", import.meta.resolve("typescript-language-server/package.json"))
);
const compiler = fileURLToPath(import.meta.resolve("typescript-api/lib/tsserver.js"));

function bridge(socket: WebSocket, directory: string): Promise<void> {
    const child = spawn(process.execPath, [executable, "--stdio"], {
        cwd: directory,
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"]
    });
    const reader = new StreamMessageReader(child.stdout),
        writer = new StreamMessageWriter(child.stdin);
    const shutdownId = "fixture-shutdown";
    const send = (message: Message) => {
        void writer.write(message).catch(() => socket.terminate());
    };
    const subscription = reader.listen((message) => {
        if ("id" in message && message.id === shutdownId) send({ jsonrpc: "2.0", method: "exit" } as Message);
        else if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
    });
    socket.on("message", (bytes) => send(JSON.parse(bytes.toString()) as Message));
    socket.on("error", () => socket.terminate());
    let timeout: ReturnType<typeof setTimeout>;
    socket.once("close", () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        send({ jsonrpc: "2.0", id: shutdownId, method: "shutdown" } as Message);
        timeout = setTimeout(() => child.kill(), 3000);
    });
    return new Promise((resolve) => {
        child.on("error", () => socket.terminate());
        child.once("close", () => {
            clearTimeout(timeout);
            subscription.dispose();
            reader.dispose();
            writer.dispose();
            socket.terminate();
            resolve();
        });
    });
}

/** One loopback project for the real-server interoperability test. */
export async function openServerProject(files: Record<string, string>) {
    const parent = resolve(tmpdir()),
        directory = await mkdtemp(join(parent, "sttropez-lsp-"));
    const remove = async () => {
        if (dirname(directory) !== parent || !basename(directory).startsWith("sttropez-lsp-"))
            throw new Error("Unexpected test directory.");
        await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    };
    try {
        for (const [name, text] of Object.entries(files)) {
            if (basename(name) !== name || !name.endsWith(".ts")) throw new Error("Expected a TypeScript file name.");
            await writeFile(join(directory, name), text);
        }
        await writeFile(
            join(directory, "tsconfig.json"),
            JSON.stringify({
                compilerOptions: { strict: true, target: "ES2022", module: "ESNext", moduleResolution: "Bundler" },
                include: ["*.ts"]
            })
        );
        const path = "/" + crypto.randomUUID();
        const sockets = new WebSocketServer({
            host: "127.0.0.1",
            port: 0,
            path,
            verifyClient: (info: { origin: string }) => !info.origin
        });
        const processes: Promise<void>[] = [];
        sockets.on("connection", (socket) => processes.push(bridge(socket, directory)));
        await once(sockets, "listening");
        const address = sockets.address();
        if (!address || typeof address === "string") throw new Error("Expected a loopback port.");
        return {
            endpoint: `ws://127.0.0.1:${address.port}${path}`,
            rootUri: pathToFileURL(directory).href,
            initializationOptions: {
                disableAutomaticTypingAcquisition: true,
                maxTsServerMemory: 512,
                tsserver: { path: compiler, useSyntaxServer: "never", logVerbosity: "off" }
            },
            close: async () => {
                const closed = new Promise<void>((resolve) => sockets.close(() => resolve()));
                for (const socket of sockets.clients) socket.terminate();
                await closed;
                await Promise.all(processes);
                await remove();
            }
        };
    } catch (error) {
        await remove();
        throw error;
    }
}
