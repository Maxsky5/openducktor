import type { SystemOpenInToolId } from "@openducktor/contracts";
import { type ReactElement, useCallback } from "react";
import { OpenInMenu } from "./agent-studio-git-panel/open-in-menu";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { useLocalRunner } from "@/lib/use-local-runner";

const LOCAL_FOLDER_ONLY = "Open In works only for a folder on this computer.";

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
  const isLocal = useLocalRunner()?.runnerId === runnerId;
  const local = isLocal ? runnerId : null;
  const open = useCallback(
    async (toolId: SystemOpenInToolId) => {
      if (!targetPath) throw new Error("The session working directory is unavailable.");
      if (!local) throw new Error(LOCAL_FOLDER_ONLY);
      await hostClient.systemOpenDirectoryInTool(local, targetPath, toolId);
    },
    [hostClient, local, targetPath],
  );
  return (
    <OpenInMenu
      runnerId={local}
      contextMode={contextMode}
      targetPath={targetPath}
      disabledReason={local ? disabledReason : LOCAL_FOLDER_ONLY}
      {...(targetLabel ? { targetLabel } : {})}
      onOpenInTool={open}
    />
  );
}
