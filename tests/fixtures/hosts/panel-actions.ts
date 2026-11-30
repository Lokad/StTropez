import { renderPanelButton, type PanelAction } from "../../../examples/shared/panel-actions.ts";
import type { Workspace } from "../../../src/index.ts";

/** Keep the button for one preview across repaints. A replacement preview gets a fresh button. */
export function createReviewKey(workspace: Workspace) {
    const keys = new WeakMap<object, number>();
    return (review: object | null | undefined): number | null => {
        if (!review) return null;
        let key = keys.get(review);
        if (key === undefined) {
            key = workspace.allocateIdentity();
            keys.set(review, key);
        }
        return key;
    };
}

export function renderPanelActions(controls: HTMLElement, actions: readonly PanelAction[]): void {
    for (const [i, action] of actions.entries()) {
        const button = controls.children.item(i) as HTMLButtonElement | null;
        renderPanelButton(button ?? controls.appendChild(controls.ownerDocument.createElement("button")), action);
    }
    while (controls.children.length > actions.length) controls.lastElementChild!.remove();
}
