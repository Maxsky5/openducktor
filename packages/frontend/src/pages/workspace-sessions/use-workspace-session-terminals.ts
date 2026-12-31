import {
  sessionDraftTerminalScope,
  workspaceSessionTerminalScope,
} from "@openducktor/frontend-core/terminals/terminal-scopes";
import {
  type SessionSubject,
  sessionSubjectId,
  type SessionWorkFolder,
} from "@openducktor/frontend-core/workspace-sessions/session-work-folder";
import { useSharedValue } from "@openducktor/frontend-core/lib/use-shared-value";
import {
  type TerminalScope,
  useTerminals,
} from "@openducktor/frontend-core/terminals/use-terminals";
import { useMemo } from "react";
import { sessionPanelOwnerKey } from "@/features/session-panels";
import { useShellPlatform } from "@/lib/shell-platform";
import type { ActiveWorkspace } from "@/types/state-slices";

export function useWorkspaceSessionTerminals({
  workspace: { workspaceId },
  subject,
  runnerId,
  folder,
}: {
  workspace: Pick<ActiveWorkspace, "workspaceId">;
  /** The session or the draft that the page shows, a stable object, or null. */
  subject: SessionSubject | null;
  /** The runner of the subject. */
  runnerId: string | null;
  /** The folder of a new terminal, a stable object. */
  folder: SessionWorkFolder;
}): ReturnType<typeof useTerminals> {
  const { terminals } = useShellPlatform();
  const scope = useMemo((): TerminalScope | null => {
    if (!subject) return null;
    const key = sessionPanelOwnerKey({
      kind: "chat",
      workspaceId,
      sessionId: sessionSubjectId(subject),
    });
    if (subject.kind === "session")
      return workspaceSessionTerminalScope({ key, workspaceId, record: subject.record });
    if (runnerId === null) return null;
    return sessionDraftTerminalScope({
      key,
      runnerId,
      workspaceId,
      draftId: subject.draft.id,
      folder,
    });
  }, [folder, runnerId, subject, workspaceId]);
  return useTerminals(
    { scope: useSharedValue(scope), isScopeLoading: false },
    { terminalBridge: terminals },
  );
}
