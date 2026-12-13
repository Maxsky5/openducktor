/** Labels of the session context menu. Both clients show the same words. Only chats can be renamed or archived. */
export const SESSION_MENU_LABELS = {
  markRead: "Mark as read",
  markUnread: "Mark as unread",
  rename: "Rename session",
  copyWorkingDirectory: "Copy working directory",
  copyExternalSessionId: "Copy external session ID",
  copySessionLink: "Copy session link",
  archive: "Archive session",
} as const;

/** The toast after a copy of a session link. */
export const SESSION_LINK_COPIED_MESSAGE = "Session link copied";

export const SIDE_CHAT_MENTION = {
  label: "Mention in parent",
  success: "Side chat mentioned in the parent draft",
  error: "Could not mention the side chat in the parent draft",
} as const;
