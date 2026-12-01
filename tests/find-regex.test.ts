import { editorState } from "./helpers/editor-state.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { Workspace } from "../src/index.ts";
import type { FindBackend, FindQueryCapture, FindPlanStep } from "../src/core/find.ts";
import type { SearchStep } from "../src/core/search.ts";
import { findForView } from "../src/browser/find.ts";
import type { FindSnapshot } from "../src/browser/index.ts";
import type { FindHost } from "../src/browser/find.ts";
import { regexMatches, regexReplacement } from "../src/core/regex-search.ts";

for (const terminal of ["ready", "failed", "cancelled"] as const)
test(`unchanged regex transfer steps preserve snapshot identity and accumulated timing through ${terminal}`, async t => {
    const workspace = new Workspace(), documentId = workspace.createTextResource({ title: "Source", key: { scope: "find", resource: "progress", variant: "working" }, text: "catcat" }).documentId;
    const view = workspace.createDocumentView(documentId), tasks = new Map<number, () => void>();
    let serial = 0, now = 0, calls = 0, disposed = false, late: ((step: SearchStep) => void) | undefined;
    const owner = Object.assign(new EventTarget(), { defaultView: { performance: { now: () => now },
        setTimeout: (work: () => void) => { tasks.set(++serial, work); return serial; }, clearTimeout: (id: number) => tasks.delete(id) } });
    const editor = { view, element: { ownerDocument: owner }, ...editorState(), activity: () => ({ input: "idle", disposed: false }), viewport: { revealRange: () => {} }, focus: () => {} } satisfies FindHost;
    const backend: FindBackend = { dispose: () => { disposed = true; }, replace: () => { throw new Error("Unexpected replacement."); }, search: () => ({
        dispose: () => {}, next: () => {
            calls++; now += calls === 52 ? 80 : calls;
            if (calls === 51 && terminal === "failed") throw new Error("Regular-expression search is unavailable in this host.");
            if (calls === 51 && terminal === "cancelled") return new Promise<SearchStep>(resolve => { late = resolve; });
            return Promise.resolve({ done: calls === 53, scanned: calls === 53 ? 6 : calls > 50 ? 3 : 0,
                readUnits: 1, matches: calls === 51 ? [{ from: 0, to: 3 }] : [] });
        } }) };
    const find = findForView(workspace, editor, { regularExpressionBackend: backend, regularExpressionDelayMs: 0 });
    find.setFlags({ regularExpression: true }); const states: FindSnapshot[] = [], stop = find.subscribe(() => states.push(find.getSnapshot()));
    const tick = async () => { const next = tasks.entries().next().value; if (next) { tasks.delete(next[0]); next[1](); } await Promise.resolve(); await Promise.resolve(); };
    try {
        find.setQuery("cat"); const initial = find.getSnapshot(); assert.equal(initial.reason, null);
        assert.equal("maxScanStepMs" in initial || "replaceTransactionMs" in initial, false);
        for (let i = 0; i < 50; i++) await tick();
        assert.equal(find.metrics().maxScanStepMs, 50);
        assert.equal(calls, 50); assert.equal(states.length, 1); assert.equal(find.getSnapshot(), initial);
        await tick();
        if (terminal === "ready") {
            const progress = find.getSnapshot(); assert.equal(progress.count, 1); assert.equal(progress.scanned, 3); assert.equal(find.metrics().maxScanStepMs, 51);
            await tick(); assert.equal(find.getSnapshot(), progress); assert.equal(states.length, 2);
            await tick(); assert.equal(find.metrics().maxScanStepMs, 80); assert.equal(states.length, 3);
        } else if (terminal === "cancelled") {
            find.cancel(); const cancelled = find.getSnapshot(); assert.equal(find.metrics().maxScanStepMs, 50);
            late!({ done: true, scanned: 6, readUnits: 0, matches: [{ from: 0, to: 3 }] }); await tick(); assert.equal(find.getSnapshot(), cancelled);
            assert.equal(states.length, 2);
        } else { assert.equal(find.getSnapshot().message, "Regular-expression search is unavailable in this host."); assert.equal(find.metrics().maxScanStepMs, 50); assert.equal(states.length, 2); }
        assert.equal(find.getSnapshot().status, terminal); assert.equal(tasks.size, 0);
        assert.equal(find.getSnapshot().reason, terminal === "ready" ? null : terminal === "failed" ? "search-failed" : "cancelled");
        t.diagnostic(JSON.stringify({ terminal, transferSteps: 50, publishedSnapshots: states.length, maxScanStepMs: find.metrics().maxScanStepMs }));
    } finally {
        stop(); find.dispose(); assert.equal(find.getSnapshot().reason, null); assert.equal(find.getSnapshot().message, "");
        view.dispose(); assert.equal(disposed, true); assert.equal(tasks.size, 0);
        assert.equal(workspace.metrics().subscriptions, 0); assert.equal(workspace.metrics().leases, 0);
    }
});

function fixture(text: string, supplied = true) {
    const workspace = new Workspace(), source = workspace.createTextResource({ title: "Source", key: { scope: "find", resource: "regex", variant: "working" }, text });
    const view = workspace.createDocumentView(source.documentId), peer = workspace.createDocumentView(source.documentId);
    let serial = 0, focused = 0, composing = false, holdSecond = false, failPlan = false, backendDisposed = false;
    let badPlan: "range" | "empty" | undefined;
    const tasks = new Map<number, () => void>(), held: (() => void)[] = [], plans: { disposed: boolean; capture: FindQueryCapture }[] = [];
    const owner = Object.assign(new EventTarget(), { defaultView: { performance, setTimeout: (work: () => void) => { tasks.set(++serial, work); return serial; }, clearTimeout: (id: number) => tasks.delete(id) } });
    const editor = { view, element: { ownerDocument: owner }, ...editorState(), activity: () => ({ disposed: false, input: composing ? "composing" : "idle" }),
        viewport: { revealRange: () => {} }, focus: () => { focused++; } } satisfies FindHost;
    const backend: FindBackend = {
        dispose: () => { backendDisposed = true; },
        search: capture => {
            const raw = capture.buffer.slice(0, capture.buffer.length), ranges = [...regexMatches(raw, capture.query, capture.matchCase, capture.wholeWord)].map(m => ({ from: m.index, to: m.index + m[0].length }));
            return { next: () => Promise.resolve({ done: true, scanned: raw.length, readUnits: raw.length, matches: ranges }), dispose: () => {} };
        },
        replace: (capture, replacement, range) => {
            const raw = capture.buffer.slice(0, capture.buffer.length), matches = [...regexMatches(raw, capture.query, capture.matchCase, capture.wholeWord, range?.from ?? 0)];
            const edits = matches.filter(m => !range || m.index === range.from && m.index + m[0].length === range.to).map(m => ({ from: m.index, to: m.index + m[0].length, insert: regexReplacement(m, replacement) }));
            const job = { disposed: false, capture }; plans.push(job); let index = 0, calls = 0;
            return { next: () => {
                const value: FindPlanStep = index < edits.length ? { done: false, edits: [edits[index++]!] } : { done: true, edits: [] }; calls++;
                if (badPlan === "empty") return Promise.resolve({ done: true, edits: [] });
                if (calls === 1 && badPlan === "range" && value.edits.length) return Promise.resolve({ done: false, edits: [{ ...value.edits[0]!, from: 1 }] });
                if (calls === 2 && failPlan) return Promise.reject(new Error("Synthetic plan failure."));
                if (calls === 2 && holdSecond) return new Promise<FindPlanStep>(resolve => held.push(() => resolve(value)));
                return Promise.resolve(value);
            }, dispose: () => { job.disposed = true; } };
        },
    };
    const find = findForView(workspace, editor, supplied ? { regularExpressionBackend: backend, regularExpressionDelayMs: 0 } : {});
    const tick = async () => { if (tasks.size) { const [id, work] = tasks.entries().next().value!; tasks.delete(id); work(); } await Promise.resolve(); await Promise.resolve(); };
    const drain = async () => { for (let turns = 0; turns < 100; turns++) { await tick(); if (!tasks.size) return; } throw new Error("Find did not yield."); };
    return { workspace, source, view, peer, owner, editor, find, plans, tick, drain,
        text: () => { const b = workspace.document(source.documentId).buffer; return b.slice(0, b.length); },
        hold: () => { holdSecond = true; }, fail: () => { failPlan = true; }, focused: () => focused,
        tamper: (kind: "range" | "empty") => { badPlan = kind; },
        compose: () => { composing = true; editor.startComposition(); },
        release: () => { held.splice(0).forEach(resolve => resolve()); },
        finish: () => { find.dispose(); held.splice(0).forEach(resolve => resolve()); view.dispose(); peer.dispose();
            assert.equal(backendDisposed, supplied);
            assert.equal(tasks.size, 0); assert.equal(workspace.metrics().subscriptions, 0); assert.equal(workspace.metrics().leases, 0); } };
}

test("regex navigation waits for its search and drops the command if the selection changes", async () => {
    const f = fixture("cat dog cat");
    try {
        f.find.setFlags({ regularExpression: true });
        f.find.setQuery("c.t");
        const initial = f.view.getSnapshot().selectionSet;
        assert.deepEqual(f.find.next(1, { whenReady: true }), { status: "done", value: "queued" });
        f.find.next(-1, { whenReady: true });
        assert.equal(f.view.getSnapshot().selectionSet, initial);
        await f.drain();
        assert.partialDeepStrictEqual(f.view.getSnapshot().selection, { anchor: 8, head: 11 });

        f.find.setQuery("d.g");
        f.find.next(1, { whenReady: true });
        f.view.setSelection({ expectedRevision: 0, selection: { anchor: 2, head: 2 } });
        await f.drain();
        assert.partialDeepStrictEqual(f.view.getSnapshot().selection, { anchor: 2, head: 2 });
    } finally { f.finish(); }
});

test("async regex find advances empty matches, accepts manual overlaps and preserves shared complete-set undo", async () => {
    const original = "😀x\r\nlast";
    const f = fixture(original);
    try {
        f.find.setFlags({ regularExpression: true });
        f.find.setQuery("(?:)");
        await f.drain();
        assert.equal(f.find.getSnapshot().count, 9);
        assert.deepEqual(f.find.matchesIn(1, 3), [{ from: 2, to: 2 }]);
        assert.deepEqual(f.find.matchesIn(9, 9), [{ from: 9, to: 9 }]);
        for (const head of [0, 2, 3, 4, 5, 6, 7, 8, 9, 0]) {
            assert.equal(f.find.next().status, "done");
            const selection = f.view.getSnapshot().selection;
            assert.deepEqual([selection.anchor, selection.head], [head, head]);
        }
        f.view.setSelections({ expectedRevision: 0, ranges: [{ anchor: 0, head: 0 }, { anchor: 3, head: 3 }] }); const selected = f.view.getSnapshot().selectionSet;
        assert.deepEqual(f.find.replaceCurrent("<>"), { status: "done", value: "queued" });
        await f.drain();
        assert.equal(f.text(), "<>" + original);
        assert.equal(f.workspace.observeHistory(f.source.documentId).getSnapshot().undoDepth, 1);
        assert.equal(f.view.getSnapshot().selection.head, 4);
        f.workspace.undo({ documentId: f.source.documentId, expectedRevision: f.workspace.document(f.source.documentId).revision });
        await f.drain();
        assert.equal(f.text(), original);
        assert.deepEqual(f.view.getSnapshot().selectionSet, selected);
        const before = f.workspace.observeHistory(f.source.documentId).getSnapshot(); f.find.replaceCurrent("$&"); await f.drain(); assert.deepEqual(f.workspace.observeHistory(f.source.documentId).getSnapshot(), before);
        assert.equal(f.view.getSnapshot().selection.head, 2);
        f.find.replaceCurrent("$&");
        await f.drain();
        assert.equal(f.view.getSnapshot().selection.head, 3);
        assert.equal(f.text(), original);
    } finally { f.finish(); }
    const overlap = fixture("aaa");
    try {
        overlap.find.setFlags({ regularExpression: true }); overlap.find.setQuery("aa"); await overlap.drain();
        overlap.view.setSelections({ expectedRevision: 0, ranges: [{ anchor: 1, head: 3 }, { anchor: 0, head: 0 }] }); const selected = overlap.view.getSnapshot().selectionSet;
        overlap.find.replaceCurrent("x"); await overlap.drain(); assert.equal(overlap.text(), "ax");
        overlap.workspace.undo({ documentId: overlap.source.documentId, expectedRevision: overlap.workspace.document(overlap.source.documentId).revision }); await overlap.drain();
        assert.equal(overlap.text(), "aaa"); assert.deepEqual(overlap.view.getSnapshot().selectionSet, selected);
    } finally { overlap.finish(); }
});

test("regex replacement keeps the configured flags and starts with the revealed match", async () => {
    const f = fixture("alpha beta beta_ BETA");
    try {
        f.find.setFlags({ wholeWord: true }); f.find.setFlags({ matchCase: false }); f.find.setFlags({ regularExpression: true });
        f.find.setQuery("beta"); await f.drain();
        const state = f.find.getSnapshot(); assert.equal(state.wholeWord, true); assert.equal(state.matchCase, false); assert.equal(state.regularExpression, true); assert.equal(state.count, 2);
        f.view.setSelection({ expectedRevision: 0, selection: { anchor: 7, head: 8 } }); // Only the "e" in the first match.
        assert.equal(f.find.replaceCurrent("x").status, "done");
        await f.drain();
        assert.equal(f.find.getSnapshot().reason, null);
        assert.equal(f.view.getSnapshot().selection.anchor, 17);
        assert.equal(f.workspace.document(f.source.documentId).revision, 0);
        f.view.setSelection({ expectedRevision: 0, selection: { anchor: 0, head: 5 } });
        assert.equal(f.find.replaceCurrent("x").status, "done");
        assert.equal(f.view.getSnapshot().selection.anchor, 6);
        assert.equal(f.workspace.document(f.source.documentId).revision, 0);
        assert.equal(f.find.replaceCurrent("x").status, "done"); await f.drain();
        assert.equal(f.text(), "alpha x beta_ BETA");
        const selected = f.view.getSnapshot().selection; assert.deepEqual([selected.anchor, selected.head], [14, 18]);
        assert.equal(f.find.replaceCurrent("x").status, "done"); await f.drain(); assert.equal(f.text(), "alpha x beta_ x");
    } finally { f.finish(); }
});

test("partial async regex plans respect selection, revision, composition, authority, option and view lifetime changes", async () => {
    for (const change of ["selection", "forwarded edit", "composition", "authority", "options", "view", "focus"] as const) {
        const f = fixture("cat cat");
        try {
            f.find.setFlags({ regularExpression: true }); f.find.setQuery("cat"); await f.drain(); f.view.setSelections({ expectedRevision: 0, ranges: [{ anchor: 0, head: 0 }, { anchor: 7, head: 7 }] });
            f.hold(); const beforeFocus = f.focused(); f.find.replaceAll("dog"); await f.tick(); await f.tick(); assert.equal(f.find.getSnapshot().status, "replacing"); assert.equal(f.text(), "cat cat");
            if (change === "focus") {
                assert.equal(f.source.metadata.getSnapshot().inputPending, true);
                assert.deepEqual(f.workspace.edit({ documentId: f.source.documentId, expectedRevision: 0, origin: "agent",
                    edits: [{ from: 0, to: 1, insert: "x" }] }), { status: "refused", reason: "input-pending" });
            }
            if (change === "selection") f.view.setSelections({ expectedRevision: 0, ranges: [{ anchor: 0, head: 0 }, { anchor: 6, head: 6 }] });
            if (change === "forwarded edit") {
                assert.deepEqual(f.workspace.edit({ documentId: f.source.documentId, expectedRevision: 0, origin: "human",
                    view: f.view, edits: [{ from: 7, to: 7, insert: " human" }] }), { status: "refused", reason: "input-pending" });
            }
            if (change === "composition") f.compose();
            if (change === "authority") f.workspace.setCapabilities(f.source.documentId, { edit: ["host"], save: true });
            if (change === "options") f.find.setFlags({ regularExpression: false });
            if (change === "view") f.view.dispose();
            if (change === "focus") f.owner.dispatchEvent(new Event("focusin"));
            f.release(); await Promise.resolve(); await f.drain();
            assert.equal(f.source.metadata.getSnapshot().inputPending, false, change);
            const replaced = change === "forwarded edit" || change === "focus";
            assert.equal(f.text(), replaced ? "dog dog" : "cat cat", change);
            assert.equal(f.workspace.observeHistory(f.source.documentId).getSnapshot().undoDepth, replaced ? 1 : 0, change);
            assert.equal(f.focused(), beforeFocus, change); assert.equal(f.plans[0]!.disposed, true, change);
            assert.equal(f.find.getSnapshot().reason, { selection: "cancelled", "forwarded edit": "replaced", composition: "composition-active",
                authority: "read-only", options: "cancelled", view: "view-unavailable", focus: "replaced" }[change], change);
            if (change === "composition") {
                assert.deepEqual(f.find.next(), { status: "refused", reason: "composition-active" }); assert.equal(f.find.getSnapshot().reason, "composition-active");
                assert.notEqual(f.find.replaceCurrent("dog").status, "done"); assert.equal(f.find.getSnapshot().reason, "composition-active");
            }
        } finally { f.finish(); }
    }
});

test("a held replacement reply cannot edit a replacement document in the same pane", async () => {
    const f = fixture("cat cat");
    const replacement = f.workspace.createTextResource({ title: "New source", key: { scope: "find", resource: "replacement", variant: "working" }, text: "cat cat" });
    const view = f.workspace.createDocumentView(replacement.documentId);
    try {
        f.find.setFlags({ regularExpression: true });
        f.find.setQuery("cat"); await f.drain();
        f.hold(); f.find.replaceAll("dog"); await f.tick(); await f.tick();
        assert.equal(f.find.getSnapshot().status, "replacing");
        f.find.dispose();
        const next = findForView(f.workspace, { ...f.editor, view });
        try {
            next.setQuery("cat"); await f.drain();
            const ready = next.getSnapshot(), selected = view.getSnapshot(), original = f.workspace.document(replacement.documentId);
            assert.equal(ready.count, 2);
            f.release(); await f.drain();
            assert.equal(f.find.getSnapshot().status, "disposed");
            assert.equal(next.getSnapshot(), ready);
            assert.equal(view.getSnapshot(), selected);
            assert.equal(f.workspace.document(replacement.documentId), original);
            assert.equal(f.workspace.observeHistory(replacement.documentId).getSnapshot().undoDepth, 0);
            assert.equal(f.text(), "cat cat");
        } finally { next.dispose(); }
    } finally { view.dispose(); f.finish(); }
});

test("missing backend, syntax errors and failed or mismatched plans cannot publish partial edits", async () => {
    const absent = fixture("cat", false);
    try { absent.find.setFlags({ regularExpression: true }); absent.find.setQuery("cat"); await absent.drain(); assert.equal(absent.find.getSnapshot().status, "failed"); assert.equal(absent.find.getSnapshot().count, 0); assert.equal(absent.text(), "cat");
        assert.equal(absent.find.getSnapshot().reason, "backend-unavailable");
        absent.find.setFlags({ regularExpression: false }); assert.equal(absent.find.getSnapshot().reason, null); await absent.drain();
        assert.equal(absent.find.getSnapshot().status, "ready"); assert.equal(absent.find.getSnapshot().count, 1);
        absent.find.setQuery(""); assert.equal(absent.find.getSnapshot().reason, null); assert.equal(absent.find.getSnapshot().message, "");
    }
    finally { absent.finish(); }
    const f = fixture("cat cat");
    try {
        f.find.setFlags({ regularExpression: true }); f.find.setQuery("("); await f.drain(); assert.equal(f.find.getSnapshot().status, "failed");
        assert.equal(f.find.getSnapshot().reason, "invalid-pattern");
        f.find.setQuery("cat"); await f.drain(); f.fail(); f.find.replaceAll("dog"); await f.drain(); assert.equal(f.text(), "cat cat"); assert.equal(f.find.getSnapshot().status, "ready"); assert.match(f.find.getSnapshot().message, /failure/);
        assert.equal(f.find.getSnapshot().reason, "replacement-failed");
        assert.equal(f.workspace.observeHistory(f.source.documentId).getSnapshot().undoDepth, 0); assert.equal(f.plans[0]!.disposed, true);
        assert.ok(Object.isFrozen(f.find.matchesIn(0, 7)));
        assert.equal(f.find.next().status, "done"); assert.equal(f.find.getSnapshot().reason, null); assert.equal(f.find.getSnapshot().message, "");
    } finally { f.finish(); }
    const wrong = fixture("cat cat");
    try {
        wrong.find.setFlags({ regularExpression: true }); wrong.find.setQuery("cat"); await wrong.drain(); wrong.tamper("range"); wrong.find.replaceAll("dog"); await wrong.drain();
        assert.equal(wrong.text(), "cat cat"); assert.match(wrong.find.getSnapshot().message, /captured search/); assert.equal(wrong.workspace.observeHistory(wrong.source.documentId).getSnapshot().undoDepth, 0);
        assert.equal(wrong.find.getSnapshot().reason, "replacement-failed");
        wrong.view.setSelection({ expectedRevision: 0, selection: { anchor: 0, head: 3 } });
        wrong.tamper("empty");
        wrong.find.replaceCurrent("dog");
        await wrong.drain();
        assert.equal(wrong.find.getSnapshot().reason, "replacement-failed");
        assert.equal(wrong.workspace.document(wrong.source.documentId).revision, 0);
    } finally { wrong.finish(); }
});
