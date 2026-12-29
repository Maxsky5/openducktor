import { rm } from "node:fs/promises";
import path from "node:path";
import { WORKSPACE_ID_PATTERN } from "@openducktor/contracts";
import type { TaskAssetFileOwner } from "./filesystem-task-asset-ownership";
import type { TaskAssetQuarantine } from "../../ports/task-asset-file-port";

type WorkspaceQuarantineFiles = {
  list(): Promise<TaskAssetQuarantine[]>;
  purge(quarantineId: string): Promise<void>;
};

export const removeWorkspaceTaskAssetData = async ({
  durableRoot,
  ownerState,
  quarantineFilesForRoot,
  workspaceId,
}: {
  durableRoot: string;
  ownerState: {
    listAll(): Promise<TaskAssetFileOwner[]>;
    quarantineRootFor(instanceId: string): string;
    stagingRoot: string;
  };
  quarantineFilesForRoot: (quarantineRoot: string) => WorkspaceQuarantineFiles;
  workspaceId: string;
}): Promise<void> => {
  if (!WORKSPACE_ID_PATTERN.test(workspaceId)) {
    throw new Error("Workspace ID is invalid for task asset cleanup.");
  }
  const owners = await ownerState.listAll();
  await rm(path.join(durableRoot, workspaceId), { force: true, recursive: true });
  for (const { instanceId } of owners)
    await rm(path.join(ownerState.stagingRoot, "instances", instanceId, workspaceId), {
      force: true,
      recursive: true,
    });
  for (const { instanceId } of owners) {
    const files = quarantineFilesForRoot(ownerState.quarantineRootFor(instanceId));
    for (const quarantine of await files.list()) {
      if (quarantine.workspaceId === workspaceId) {
        await files.purge(quarantine.id);
      }
    }
  }
};
