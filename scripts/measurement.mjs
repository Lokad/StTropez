import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { arch, cpus, freemem, totalmem, platform, release, loadavg } from "node:os";

/**
 * @param {readonly number[]} samples
 * @returns {{samples: readonly number[], n: number, max: number, p50: number, p95: number, statistic: "max" | "p95"}}
 */
export function distribution(samples) {
    const sorted = [...samples];
    // Validate the captured values; iteration materializes missing array elements.
    if (!sorted.length || sorted.some((sample) => !Number.isFinite(sample) || sample < 0))
        throw new Error("Missing or invalid timing samples.");
    sorted.sort((a, b) => a - b);
    /** @param {0.5 | 0.95 | 1} fraction */
    const percentile = (fraction) => {
        // These nearest ranks are within the validated, non-empty array.
        return /** @type {number} */ (sorted[Math.ceil(sorted.length * fraction) - 1]);
    };
    return {
        samples,
        n: sorted.length,
        max: percentile(1),
        p50: percentile(0.5),
        p95: percentile(0.95),
        statistic: sorted.length < 20 ? "max" : "p95"
    };
}

export function sourceCommit() {
    try {
        return execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            windowsHide: true
        }).trim();
    } catch {
        return null;
    }
}

export async function sourceIdentity() {
    // Index entries survive an unstaged deletion. Exclude only Git's known removals;
    // a later disappearance or any other read failure still rejects the capture.
    const deleted = new Set(
        execFileSync("git", ["ls-files", "--deleted", "-z"], { encoding: "utf8", windowsHide: true }).split("\0")
    );
    const paths = execFileSync(
        "git",
        ["ls-files", "--cached", "--others", "--exclude-standard", "--deduplicate", "-z"],
        { encoding: "utf8", windowsHide: true }
    )
        .split("\0")
        .filter((path) => path && !deleted.has(path))
        .sort();
    const hash = createHash("sha256");
    const files = [];
    for (const path of paths) {
        const bytes = await readFile(path);
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        hash.update(path).update("\0").update(sha256).update("\0");
        files.push({ path, sha256 });
    }
    return { commit: sourceCommit(), sha256: hash.digest("hex"), files };
}

export function environment() {
    return {
        node: process.version,
        platform: platform(),
        release: release(),
        arch: arch(),
        cpu: cpus()[0]?.model,
        logicalCpus: cpus().length,
        totalMemory: totalmem(),
        availableMemory: freemem(),
        loadAverage: platform() === "win32" ? null : loadavg()
    };
}
