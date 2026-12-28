import type { SystemOpenInToolId } from "@openducktor/contracts";
import { type ReactElement, useCallback } from "react";
import { OpenInMenu } from "./agent-studio-git-panel/open-in-menu";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import { useShellPlatform } from "@/lib/shell-platform";

export function SessionOpenInAction({
  runnerId,
  contextMode,
  targetPath,
  disabledReason,
  targetLabel,
}: {
  runnerId: string | null;
  contextMode: "repository" | "worktree";
  targetPath: string | null;
  disabledReason: string | null;
  targetLabel?: string;
}): ReactElement {
  const hostClient = useHostClient();
  const { remoteConnection } = useShellPlatform();
  const runner = useRunners().data?.runners.find((row) => row.runnerId === runnerId);
  const local = !remoteConnection && runner?.kind === "embedded" && runner.status === "online";
  const open = useCallback(
    async (toolId: SystemOpenInToolId) => {
      if (!targetPath) throw new Error("The session working directory is unavailable.");
      if (!local || !runnerId) throw new Error("Open in requires a local checkout.");
      await hostClient.systemOpenDirectoryInTool(runnerId, targetPath, toolId);
    },
    [hostClient, runnerId, local, targetPath],
  );
  return (
    <OpenInMenu
      runnerId={local ? runnerId : null}
      contextMode={contextMode}
      targetPath={targetPath}
      disabledReason={local ? disabledReason : "Open in requires a local checkout."}
      {...(targetLabel ? { targetLabel } : {})}
      onOpenInTool={open}
    />
  );
}
