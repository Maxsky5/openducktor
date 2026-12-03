import { createContext, useContext } from "react";

/**
 * The slots of the editor layout: its full-width header, and its right panel, which shows the chat
 * and the details of the selection.
 */
export type EditorSidePanel = {
  /**
   * The element that shows the details while the panel is on its Details tab. It is null while
   * the panel is closed.
   */
  readonly detailsSlot: HTMLElement | null;
  /**
   * The element of the full-width header that shows the header of the open editor, or null before
   * the layout mounts it.
   */
  readonly headerSlot: HTMLElement | null;
};

export const EditorSidePanelContext = createContext<EditorSidePanel | null>(null);

/** The right panel of the editor layout, or null for an editor outside that layout. */
export const useEditorSidePanel = (): EditorSidePanel | null => useContext(EditorSidePanelContext);

/**
 * Marks the chat in the right panel. The keys of the editor, such as Undo and Escape, skip it, so
 * a key in the chat never changes the workflow.
 */
export const EDITOR_CHAT_ATTRIBUTE = "data-workflow-editor-chat";

/** Whether a key or a pointer event comes from the chat in the right panel. */
export const isEditorChatTarget = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(`[${EDITOR_CHAT_ATTRIBUTE}]`) !== null;
