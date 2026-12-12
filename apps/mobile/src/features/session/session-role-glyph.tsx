import { useRoleIconOf } from "@openducktor/frontend-core/sessions/session-role-icon";
import { useTranscriptSessions } from "@openducktor/frontend-core/sessions/transcript/transcript-session-references";
import type { ReactElement } from "react";
import { RoleIcon } from "@/ui/brand-icons";

/**
 * The desktop `SessionIcon` of a task session: the icon of its role, as the Sessions list draws
 * it, or the generic agent icon for a role that the address does not name.
 */
type SessionRoleGlyphProps = { role: string | null; size: number; color: string };

export function SessionRoleGlyph(props: SessionRoleGlyphProps): ReactElement {
  // A glyph of a transcript reads the role icons that the transcript already read.
  const transcript = useTranscriptSessions();
  return transcript ? (
    <RoleIcon hint={transcript.roleIconOf(props.role)} size={props.size} color={props.color} />
  ) : (
    <QueriedSessionRoleGlyph {...props} />
  );
}

function QueriedSessionRoleGlyph({ role, size, color }: SessionRoleGlyphProps): ReactElement {
  const hint = useRoleIconOf()(role);
  return <RoleIcon hint={hint} size={size} color={color} />;
}
