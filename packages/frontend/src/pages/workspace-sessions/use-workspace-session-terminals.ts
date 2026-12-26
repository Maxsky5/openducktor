import {
  sessionDraftTerminalScope,
  workspaceSessionTerminalScope,
} from "@openducktor/frontend-core/terminals/terminal-scopes";
import {
  type SessionSubject,
  sessionSubjectId,
  sessionWorkFolder,
} from "@openducktor/frontend-core/workspace-sessions/session-work-folder";
import {
  type TerminalScope,
  useTerminals,
} from "@openducktor/frontend-core/terminals/use-terminals";
import { useMemo } from "react";
import { sessionPanelOwnerKey } from "@/features/session-panels";
import { useShellPlatform } from "@/lib/shell-platform";
import type { ActiveWorkspace } from "@/types/state-slices";

export function useWorkspaceSessionTerminals({
  workspace,
  subject,
}: {
  workspace: ActiveWorkspace;
  /** The session or the draft that the page shows, a stable object, or null. */
  subject: SessionSubject | null;
}): ReturnType<typeof useTerminals> {
  const { terminals } = useShellPlatform();
  const scope = useMemo((): TerminalScope | null => {
    if (!subject) return null;
    const { workspaceId, checkout } = workspace;
    const key = sessionPanelOwnerKey({
      kind: "chat",
      workspaceId,
      sessionId: sessionSubjectId(subject),
    });
    if (subject.kind === "session")
      return workspaceSessionTerminalScope({ key, workspaceId, record: subject.record });
    if (!checkout) return null;
    return sessionDraftTerminalScope({
      key,
      runnerId: checkout.runnerId,
      workspaceId,
      draftId: subject.draft.id,
      folder: sessionWorkFolder(subject, checkout.repoPath),
    });
  }, [subject, workspace]);
  return useTerminals({ scope, isScopeLoading: false }, { terminalBridge: terminals });
}
