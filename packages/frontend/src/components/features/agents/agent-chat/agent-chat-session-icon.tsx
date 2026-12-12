import { ChildRuntimeIcon } from "@/features/session-panels/session-child-rows";
import type {
  SessionAddress,
  SessionKey,
  SessionDirectoryEntry,
  WorkflowIcon,
} from "@openducktor/contracts";
import { useTranscriptSessions } from "@openducktor/frontend-core/sessions/transcript/transcript-session-references";
import {
  sessionRoleOf,
  useRoleIconOf,
} from "@openducktor/frontend-core/sessions/session-role-icon";
import { MessagesSquare } from "lucide-react";
import type { ReactElement } from "react";
import { roleIconForHint } from "@/lib/agent-role-presentation";
import { cn } from "@/lib/utils";

type SessionIconProps = {
  address: SessionAddress | SessionKey;
  entry?: SessionDirectoryEntry;
  className?: string;
};

/**
 * The icon of a session: the chat icon, or the icon of the role of a task session. An icon in a
 * transcript reads the role icons that the transcript already read.
 */
export function SessionIcon(props: SessionIconProps): ReactElement {
  const transcript = useTranscriptSessions();
  if (props.entry?.sideChat) return <ChildRuntimeIcon runtime={props.entry} />;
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
