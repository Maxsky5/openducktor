import type { WorkspaceRecord } from "@openducktor/contracts";
import { useRouter } from "expo-router";
import type { ReactElement, ReactNode } from "react";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { HostConnectionState, useHostUnavailable } from "@/host-session/host-connection-state";
import { routes } from "@/navigation/routes";
import { Button } from "@/ui/button";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";
import { workspaceCheckoutMissingFailure } from "./workspace-checkout-missing";

export function NoOpenWorkspaceState(): ReactElement {
  const router = useRouter();
  return (
    <EmptyState
      icon="folder-open"
      title="No Open Workspace"
      message="Connect a runner, then choose a Git folder or clone a repository."
      action={
        <Button
          label="Open Runners"
          icon="server"
          variant="tinted"
          onPress={() => router.push(routes.runners())}
        />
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

/**
 * A view that reads the repository folder of a workspace that has none on the host. Check Again
 * reads the workspaces again, so the view shows when the host lists the folder.
 */
export function WorkspaceCheckoutMissingState({
  workspace,
}: {
  workspace: Pick<WorkspaceRecord, "workspaceName">;
}): ReactElement {
  const { refreshWorkspaces } = useMobileWorkspaces();
  const failure = workspaceCheckoutMissingFailure(workspace.workspaceName);
  return (
    <ErrorState
      title={failure.title}
      message={failure.message}
      onRetry={refreshWorkspaces}
      retryLabel="Check Again"
    />
  );
}
