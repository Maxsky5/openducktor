/** True for the menu key and Shift+F10, which open a context menu from the keyboard. */
export const isContextMenuKey = (event: Pick<KeyboardEvent, "key" | "shiftKey">): boolean =>
  event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);

/** Opens the context menu of a trigger without a pointer, such as from a key or a button. */
export const openContextMenuAt = (trigger: Element, clientX: number, clientY: number): void => {
  trigger.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY }),
  );
};
