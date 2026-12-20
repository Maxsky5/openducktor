/** True for the menu key and Shift+F10, which open a context menu from the keyboard. */
export const isContextMenuKey = (event: Pick<KeyboardEvent, "key" | "shiftKey">): boolean =>
  event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
