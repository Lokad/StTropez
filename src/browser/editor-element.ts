/** Create a styled editor part in its owning document, including embedded hosts. */
export function editorElement<K extends keyof HTMLElementTagNameMap>(owner: Document, tag: K, part: string) {
    const element = owner.createElement(tag);
    element.className = "st-" + part;
    return element;
}

export function requireEmptyMount(host: HTMLElement): void {
    if (host.hasAttribute("data-st-mounted")) {
        throw new Error("This host already has an editor. Dispose the existing mount or use another host.");
    }
}

export function controlButton(parent: HTMLElement, label: string, action?: () => void, previous?: HTMLButtonElement) {
    const button = parent.ownerDocument.createElement("button");
    button.type = "button";
    button.textContent = label;
    if (action) button.onclick = action;
    if (previous) previous.replaceWith(button);
    else parent.append(button);
    return button;
}
