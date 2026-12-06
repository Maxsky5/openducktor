import type { SessionAddress, SessionKey, WorkflowIcon } from "@openducktor/contracts";
import { useTranscriptSessions } from "@openducktor/frontend-core/sessions/transcript/transcript-session-references";
import {
  sessionRoleOf,
  useRoleIconOf,
} from "@openducktor/frontend-core/sessions/session-role-icon";
import { type LucideIcon, MessagesSquare } from "lucide-react";
import { createElement, type ReactElement, useCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { roleIconForHint } from "@/lib/agent-role-presentation";
import { cn } from "@/lib/utils";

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

type SessionIconProps = { address: SessionAddress | SessionKey; className?: string };

/**
 * The icon of a session: the chat icon, or the icon of the role of a task session. An icon in a
 * transcript reads the role icons that the transcript already read.
 */
export function SessionIcon(props: SessionIconProps): ReactElement {
  const transcript = useTranscriptSessions();
  return transcript ? (
    <SessionIconView {...props} hint={transcript.roleIconOf(sessionRoleOf(props.address))} />
  ) : (
    <QueriedSessionIcon {...props} />
  );
}

function QueriedSessionIcon(props: SessionIconProps): ReactElement {
  const roleIconOf = useRoleIconOf();
  return <SessionIconView {...props} hint={roleIconOf(sessionRoleOf(props.address))} />;
}

function SessionIconView({
  address,
  className,
  hint,
}: SessionIconProps & { hint: WorkflowIcon | undefined }): ReactElement {
  const Icon = address.kind === "workspace" ? MessagesSquare : roleIconForHint(hint);
  return <Icon aria-hidden="true" className={cn("size-3.5", className)} />;
}
