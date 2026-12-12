import type { SessionAddress, SessionKey } from "@openducktor/contracts";
import {
  sessionRoleOf,
  useRoleIconOf,
} from "@openducktor/frontend-core/sessions/session-role-icon";
import { type LucideIcon, MessagesSquare } from "lucide-react";
import { createElement, useCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { roleIconForHint } from "@/lib/agent-role-presentation";

/** The icon of a session and a key that changes with it. */
export type SessionIconOf = (address: SessionAddress | SessionKey) => {
  Icon: LucideIcon;
  key: string;
};

/**
 * The icon of each session, as the sidebar draws it: the chat icon for a chat, and the icon of its
 * role for a task session. The role icons come from the workflow catalog that the app loads at start.
 */
export const useSessionIconOf = (): SessionIconOf => {
  const roleIconOf = useRoleIconOf();
  return useCallback(
    (address) => {
      if (address.kind === "workspace") return { Icon: MessagesSquare, key: "chat" };
      // A session ID names no role, so its task session shows the generic agent icon.
      const hint = roleIconOf(sessionRoleOf(address));
      return { Icon: roleIconForHint(hint), key: `role:${hint ?? "agent"}` };
    },
    [roleIconOf],
  );
};

const iconMarkups = new Map<LucideIcon, string>();

/** The markup of a session icon, for the chips that the composer draws as markup. */
export const sessionIconMarkup = (Icon: LucideIcon): string => {
  const known = iconMarkups.get(Icon);
  if (known !== undefined) return known;
  const markup = renderToStaticMarkup(
    createElement(Icon, { "aria-hidden": true, className: "size-3.5" }),
  );
  iconMarkups.set(Icon, markup);
  return markup;
};
