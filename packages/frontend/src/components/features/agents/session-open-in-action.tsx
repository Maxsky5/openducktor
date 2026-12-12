import type { SystemOpenInToolId } from "@openducktor/contracts";
import { type ReactElement, useCallback } from "react";
import { OpenInMenu } from "./agent-studio-git-panel/open-in-menu";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { loadEmbeddedRunnerId } from "@openducktor/frontend-core/queries/runners";
import { useQueryClient } from "@tanstack/react-query";

export function SessionOpenInAction({
  contextMode,
  targetPath,
  disabledReason,
  targetLabel,
}: {
  contextMode: "repository" | "worktree";
  targetPath: string | null;
  disabledReason: string | null;
  targetLabel?: string;
}): ReactElement {
  const hostClient = useHostClient();
  const queryClient = useQueryClient();
  const open = useCallback(
    async (toolId: SystemOpenInToolId) => {
      if (!targetPath) throw new Error("The session working directory is unavailable.");
      // Open In is a machine command, so the embedded runner opens the folder.
      const runnerId = await loadEmbeddedRunnerId(queryClient);
      await hostClient.systemOpenDirectoryInTool(runnerId, targetPath, toolId);
    },
    [hostClient, queryClient, targetPath],
  );
  return (
    <OpenInMenu
      contextMode={contextMode}
      targetPath={targetPath}
      disabledReason={disabledReason}
      {...(targetLabel ? { targetLabel } : {})}
      onOpenInTool={open}
    />
  );
}
