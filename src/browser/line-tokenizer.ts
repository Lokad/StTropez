import { invalidType, throwDisposed } from "../core/bounds.ts";
import { emptyList } from "../core/empty-list.ts";
import { forwardedChanges } from "../core/positions.ts";
import type { BufferLine } from "../core/text-buffer.ts";
import { createCooperativeRunner } from "./cooperative-runner.ts";
import type { TextEditor } from "./text-editor.ts";
import type { InlineDecoration } from "./viewport.ts";

export type TokenizerState = string | number | boolean | null;
export interface LineTokens<State> {
    readonly endState: State;
    readonly decorations: readonly InlineDecoration[];
}
type CachedRow<State> = LineTokens<State> & { from: number; incoming: State };
type RowEntry<State> = CachedRow<State> | { incoming: State };

export function checkedState<T extends TokenizerState>(state: T): T {
    if (state !== null && typeof state !== "string" && typeof state !== "number" && typeof state !== "boolean") {
        invalidType("tokenizer state");
    }
    return state;
}

/** A synchronous line lexer with document offsets. Return identical immutable states when lexing converges. */
export interface LineTokenizer<State extends TokenizerState> extends Readonly<{
    /** Return document-offset spans and the state to pass to the next line. */
    tokenize(line: BufferLine, state: State): LineTokens<NoInfer<State>>;
}> {
    /** Return the incoming lexer state for the first line. */
    readonly initialState: () => State;
    /** Order this layer relative to other decorations. */
    readonly order?: number;
    /** Include this layer’s colors when drawing the minimap. */
    readonly minimap?: boolean;
}

/** Color one editor and reuse unchanged lines when their incoming lexer state agrees. */
export function attachLineTokenizer<State extends TokenizerState>(
    editor: TextEditor,
    options: LineTokenizer<State>
): () => void {
    const { workspace, view, signal } = editor;
    if (signal.aborted) throwDisposed("Editor");
    const observed = workspace.observeDocument(view.documentId);
    const notifications = workspace.createNotificationScope();
    const runner = createCooperativeRunner(editor.element.ownerDocument.defaultView!);
    let rows: (RowEntry<State> | undefined)[] = [];
    let document = observed.getSnapshot();
    let next = 0;
    let requested = -1;
    let scheduled = false;

    function lex(index: number, state: State) {
        const source = document!;
        const line = source.buffer.line(index);
        let tokenized: LineTokens<State>;
        try {
            tokenized = options.tokenize(line, state);
            checkedState(tokenized.endState);
        } catch (error) {
            notifications.report(error);
            tokenized = { endState: state, decorations: emptyList };
        }
        if (source === document) return (rows[index] = { ...tokenized, from: line.from, incoming: state });
    }

    function advance() {
        let state: State;
        try {
            state = next ? (rows[next - 1] as CachedRow<State>).endState : checkedState(options.initialState());
        } catch (error) {
            // A failed seed has no usable lexical state. Retry from the start on the next change.
            rows = [];
            next = document!.buffer.lineCount;
            notifications.report(error);
            return;
        }
        const cached = rows[next];
        if ((cached && "endState" in cached && Object.is(state, cached.incoming)) || lex(next, state)) next++;
    }

    function schedule() {
        if (scheduled) return;
        scheduled = true;
        runner.schedule(() => {
            scheduled = false;
            const first = next;
            if (!document || first > requested) return;
            runner.slice(advance, () => next <= requested, Infinity);
            if (next > first) layer.invalidate(first, Math.min(next, requested + 1));
            if (next <= requested) schedule();
        });
    }

    const layer = editor.decorations.addProvider({
        order: options.order ?? 0,
        minimap: options.minimap ?? true,
        provide(line) {
            if (!document || line.revision !== document.revision) return emptyList;
            if (line.line === next) advance();
            if (line.line >= next) {
                requested = Math.max(requested, line.line);
                schedule();
            }
            const cached = rows[line.line];
            const row = cached && ("decorations" in cached ? cached : lex(line.line, cached.incoming));
            if (!row) return emptyList;
            const shift = line.lineStart - row.from;
            if (!shift || !row.decorations.length) return row.decorations;
            return row.decorations.map((mark) => ({ ...mark, from: mark.from + shift, to: mark.to + shift }));
        }
    });
    const unsubscribe = observed.subscribe(() => {
        const previous = document;
        document = observed.getSnapshot();
        if (document?.buffer === previous?.buffer) return;
        runner.cancel();
        scheduled = false;
        requested = -1;
        const change = document?.change;
        const before = previous?.buffer,
            after = document?.buffer;
        const edits =
            change && change.previousRevision === previous?.revision ? forwardedChanges(change.mapping) : undefined;
        let first = 0;
        if (before && after && edits?.length) {
            first = before.lineAt(edits[0]!.from);
            const old = rows;
            rows = old.slice(0, first);
            let oldLine = first,
                newLine = first,
                delta = 0;
            for (const edit of edits) {
                const start = before.lineAt(edit.from);
                if (start >= old.length) break;
                while (oldLine < start) rows[newLine++] = old[oldLine++];
                const end = before.lineAt(edit.to);
                const updated = after.lineAt(edit.from + delta + edit.insertedLength);
                const cached = old[start];
                // Repaint edited visible lines immediately. The forward pass checks their incoming state.
                if (cached && start === end && updated === after.lineAt(edit.from + delta))
                    rows[updated] = { incoming: cached.incoming };
                oldLine = end + 1;
                newLine = updated + 1;
                delta += edit.insertedLength - (edit.to - edit.from);
            }
            while (oldLine < old.length) rows[newLine++] = old[oldLine++];
        } else {
            rows = [];
        }
        next = Math.min(next, first, rows.length);
        layer.invalidate(first);
    });

    function dispose() {
        signal.removeEventListener("abort", dispose);
        runner.cancel();
        unsubscribe();
        layer.dispose();
        rows.length = 0;
        requested = -1;
        document = undefined;
    }
    signal.addEventListener("abort", dispose, { once: true });
    return dispose;
}
