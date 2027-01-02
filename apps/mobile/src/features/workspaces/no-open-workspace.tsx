import type { WorkspaceRecord } from "@openducktor/contracts";
import { useOffersNoProject } from "@openducktor/frontend-core/workspaces/use-no-project";
import { UNUSED_NO_PROJECT_WORKSPACE } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { useRouter } from "expo-router";
import type { ReactElement, ReactNode } from "react";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { useOpenNewChat } from "@/features/new-chat/use-open-workspace-chat";
import { HostConnectionState, useHostUnavailable } from "@/host-session/host-connection-state";
import { routes } from "@/navigation/routes";
import { Button } from "@/ui/button";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";
import { NO_PROJECT_ICON } from "./workspace-tile";

/** A host without an open workspace. The user can set one up, or start a No project session. */
export function NoOpenWorkspaceState({
  onLeave,
}: {
  /** Closes the sheet that shows this state, before the new session opens. */
  onLeave?: () => void;
}): ReactElement {
  const router = useRouter();
  const openNewChat = useOpenNewChat();
  const offersNoProject = useOffersNoProject();
  return (
    <EmptyState
      icon="folder-open"
      title="No Open Workspace"
      message={
        offersNoProject
          ? "Open a Git folder, clone a repository, or continue without a project."
          : "Open a Git folder or clone a repository."
      }
      action={
        <>
          <Button
            label="Open Runners"
            icon="server"
            variant="tinted"
            onPress={() => router.push(routes.runners())}
          />
          {offersNoProject ? (
            <Button
              label="Continue Without a Project"
              icon={NO_PROJECT_ICON}
              variant="outline"
              accessibilityHint="Opens a new session."
              onPress={() => {
                onLeave?.();
                openNewChat(UNUSED_NO_PROJECT_WORKSPACE.workspaceId);
              }}
            />
          ) : null}
        </>
      }
    />
  );
}

/**
 * Renders a selected-workspace view only when the host lists a workspace. Tasks, Archived Chats,
 * and the workflow sheets use it for their loading, failure, and no-workspace states.
 */
export function SelectedWorkspaceGate({
  loading,
  children,
}: {
  /** The first-load placeholder, such as skeleton rows in the layout of the list that loads. */
  loading?: ReactElement | undefined;
  children: (workspace: WorkspaceRecord) => ReactNode;
}): ReactNode {
  const router = useRouter();
  const { selectedWorkspace, isLoading, error, refreshWorkspaces } = useMobileWorkspaces();
  const hostUnavailable = useHostUnavailable();
  if (selectedWorkspace) return children(selectedWorkspace);
  // Without a host, the workspace read fails for that reason only, so the screen says so once.
  if (hostUnavailable) return <HostConnectionState />;
  if (isLoading) return loading ?? <LoadingState label="Loading workspaces" />;
  if (error) {
    return (
      <ErrorState
        title="Workspaces did not load"
        message={error}
        onRetry={refreshWorkspaces}
        action={
          <Button
            label="Choose Workspace"
            variant="plain"
            onPress={() => router.push(routes.workspaceSwitcher())}
          />
        }
      />
    );
  }
  return <NoOpenWorkspaceState />;
}

/** A sheet of a workspace that is not the selected one. */
export function OtherWorkspaceState(): ReactElement {
  return (
    <EmptyState
      icon="link-off"
      title="Another Workspace Is Selected"
      message="This sheet belongs to another workspace. Close it, select that workspace, and open the sheet again."
    />
  );
}
