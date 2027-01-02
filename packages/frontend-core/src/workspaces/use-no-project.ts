import { REMOTE_NO_PROJECT_CAPABILITY, type WorkspaceRecord } from "@openducktor/contracts";
import { useMemo, useSyncExternalStore } from "react";
import { useClientConnection } from "../connection/client-connection-react";
import { useHostCapability } from "../connection/use-host-capability";
import { hasNoProject, hasRepository, UNUSED_NO_PROJECT_WORKSPACE } from "./workspace-functions";

/** Whether the client can offer No project. An older host does not run it. */
export const useOffersNoProject = (): boolean => useHostCapability(REMOTE_NO_PROJECT_CAPABILITY);

/**
 * The workspaces that a new session can use. No project comes last before its first use. After it,
 * the open workspaces have it at the position that the user gave it.
 */
export const useSessionWorkspaceChoices = (
  workspaces: readonly WorkspaceRecord[],
): readonly WorkspaceRecord[] => {
  const offersNoProject = useOffersNoProject();
  return useMemo(
    () =>
      offersNoProject && !hasNoProject(workspaces)
        ? [...workspaces, UNUSED_NO_PROJECT_WORKSPACE]
        : workspaces,
    [offersNoProject, workspaces],
  );
};

/**
 * The workspaces of a session list that covers every open workspace. Before the first use of No
 * project, it comes last while it has a draft, so the user finds the draft again.
 */
export const useSessionListWorkspaces = (
  workspaces: readonly WorkspaceRecord[],
): readonly WorkspaceRecord[] => {
  const store = useClientConnection().drafts.newWorkspaceSessions;
  const readHasDraft = () => store.getSnapshot().some((draft) => !hasRepository(draft));
  const hasDraft = useSyncExternalStore(store.subscribe, readHasDraft, readHasDraft);
  const choices = useSessionWorkspaceChoices(workspaces);
  return hasDraft ? choices : workspaces;
};
