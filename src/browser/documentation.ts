import { parseDocumentation } from "../core/documentation.ts";
import type { DocumentationContent, DocumentationInline } from "../core/documentation.ts";
import { TextBuffer } from "../core/text-buffer.ts";
import { applyDecorationProperties, decorationParts } from "./decoration-parts.ts";
import { checkedState, type LineTokenizer, type TokenizerState } from "./line-tokenizer.ts";
import type { TextEditor } from "./text-editor.ts";

export interface DocumentationOptions {
    /** Opaque destinations are inert unless the host explicitly supplies an opening policy. */
    readonly canOpenLink?: (target: string) => boolean;
    /** Open a URI accepted by the host’s link policy. */
    readonly openLink?: (target: string) => void;
}

export type DocumentationView = Readonly<{
    element: HTMLDivElement;
    setContent: (content: DocumentationContent) => void;
    dispose: () => void;
}>;

/** Small documentation presentation, not a general Markdown engine. No HTML or automatic URLs. */
export function mountDocumentation(
    host: HTMLElement,
    options: DocumentationOptions = {},
    editor?: TextEditor
): DocumentationView {
    const owner = host.ownerDocument,
        element = owner.createElement("div"),
        events = new AbortController();
    element.className = "st-documentation";
    host.append(element);
    let disposed = false,
        current: DocumentationContent | undefined,
        tokenizer: LineTokenizer<TokenizerState> | undefined,
        languageId: string | undefined,
        links = new WeakMap<HTMLButtonElement, string>();
    const node = (tag: string, parent: Node, text?: string) => {
        const child = owner.createElement(tag);
        if (text !== undefined) child.textContent = text;
        parent.appendChild(child);
        return child;
    };
    const code = (parent: Node, value: string, language: string) => {
        const body = node("code", node("pre", parent));
        if (language) body.dataset.language = language;
        if (language && language === languageId && tokenizer) {
            try {
                const buffer = TextBuffer.from(value);
                let state = checkedState(tokenizer.initialState());
                let end = 0;
                for (let i = 0; i < buffer.lineCount; i++) {
                    const line = buffer.line(i);
                    if (line.from > end) body.append(value.slice(end, line.from));
                    const tokens = tokenizer.tokenize(line, state);
                    state = checkedState(tokens.endState);
                    for (const part of decorationParts(
                        line.text,
                        line.from,
                        line.to,
                        value.length,
                        tokens.decorations,
                        []
                    )) {
                        if (!part.text) continue;
                        if (part.className) {
                            const span = node("span", body, part.text);
                            span.className = part.className;
                            applyDecorationProperties(span, part.properties);
                        } else body.append(part.text);
                    }
                    end = line.to;
                }
                return;
            } catch (error) {
                editor!.workspace.createNotificationScope().report(error);
            }
        }
        body.textContent = value;
    };
    const inline = (parent: Node, content: readonly DocumentationInline[]) => {
        for (const part of content) {
            if (part.kind === "text") parent.appendChild(owner.createTextNode(part.value));
            else if (part.kind === "code") node("code", parent, part.value);
            else if (part.kind === "link") {
                const active = !!options.openLink && (options.canOpenLink?.(part.target) ?? true);
                const link = node(active ? "button" : "span", parent);
                link.className = "st-documentation-link";
                link.title = part.title;
                if (link instanceof owner.defaultView!.HTMLButtonElement) {
                    link.type = "button";
                    links.set(link, part.target);
                }
                inline(link, part.children);
            } else inline(node(part.kind, parent), part.children);
        }
    };
    element.addEventListener(
        "click",
        (event) => {
            const target = (event.target as Element).closest("button"),
                destination = target ? links.get(target) : undefined;
            if (
                disposed ||
                destination === undefined ||
                !element.contains(target) ||
                (options.canOpenLink && !options.canOpenLink(destination))
            )
                return;
            event.preventDefault();
            options.openLink?.(destination);
        },
        { signal: events.signal }
    );
    return Object.freeze({
        element,
        setContent: (content: DocumentationContent) => {
            if (disposed) return;
            const nextTokenizer = content.length ? editor?.settings().language.tokenizer : undefined;
            const nextLanguage = nextTokenizer && editor?.document().language?.languageId;
            if (content === current && tokenizer === nextTokenizer && languageId === nextLanguage) return;
            tokenizer = nextTokenizer;
            languageId = nextLanguage;
            const fragment = owner.createDocumentFragment();
            links = new WeakMap();
            for (const part of parseDocumentation(content)) {
                if (part.kind === "code") code(fragment, part.value, part.language);
                else if (part.kind === "paragraph") inline(node("p", fragment), part.children);
                else if (part.kind === "rule") node("hr", fragment);
                else if (part.kind === "heading") inline(node("h" + part.level, fragment), part.children);
                else if (part.kind === "quote") {
                    const quote = node("blockquote", fragment);
                    for (const paragraph of part.paragraphs) inline(node("p", quote), paragraph);
                } else if (part.kind === "list") {
                    const list = node(part.start === null ? "ul" : "ol", fragment);
                    if (part.start !== null) (list as HTMLOListElement).start = part.start;
                    for (const item of part.items) inline(node("li", list), item);
                } else {
                    const plain = node("p", fragment, part.value);
                    plain.className = "st-documentation-plain";
                }
            }
            current = content;
            element.replaceChildren(fragment);
        },
        dispose: () => {
            if (disposed) return;
            disposed = true;
            events.abort();
            links = new WeakMap();
            current = undefined;
            element.remove();
        }
    });
}
