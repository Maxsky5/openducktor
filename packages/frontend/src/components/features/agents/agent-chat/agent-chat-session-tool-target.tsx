import {
  type SessionToolTarget,
  sessionToolTargetKey,
} from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import type { ReactElement } from "react";
import { cn } from "@/lib/utils";
import { useActiveWorkspace } from "@/state/app-state-provider";
import { chatChipClassName } from "./agent-chat-chip-tone";
import { AgentChatSessionChip, SESSION_CHIP_COMPACT_CLASS_NAME } from "./agent-chat-session-chip";

/**
 * The session that a session tool call names, as a chip. A session ID of the input resolves in the
 * open workspace, as the host resolves it in the workspace of the session. A value that names no
 * session shows as it is.
 */
export function SessionToolTargetChip({ target }: { target: SessionToolTarget }): ReactElement {
  const workspace = useActiveWorkspace();
  const key = sessionToolTargetKey(target, workspace?.workspaceId ?? null);
  if (key === null) {
    return (
      <span
        className={chatChipClassName(
          "unavailable",
          cn(SESSION_CHIP_COMPACT_CLASS_NAME, "font-mono"),
        )}
        title={target.label}
      >
        <span className="min-w-0 truncate">{target.label}</span>
      </span>
    );
  }
  // The chip stays above the press area of its line or card, so a click opens the session.
  return (
    <span className="pointer-events-auto relative inline-flex min-w-0 max-w-72">
      <AgentChatSessionChip
        address={key}
        title={target.title}
        className={SESSION_CHIP_COMPACT_CLASS_NAME}
      />
    </span>
  );
}
