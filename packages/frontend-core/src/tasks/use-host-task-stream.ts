import { checkoutForRunner, type WorkspaceRecord, type WorkspaceRef } from "@openducktor/contracts";
import { workspaceScopeKey } from "../queries/workspace-scope";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useHostConnection } from "../connection/client-connection-react";
import { useOpenWorkspaceTaskLists } from "../queries/use-open-workspace-task-lists";
import { useAgentSessionsContext } from "../sessions/session-contexts";
import { hasTaskBoard } from "../workspaces/workspace-functions";
import {
  createHostTaskStreamController,
  type HostTaskStreamInput,
} from "./host-task-stream-controller";
import { summarizeTaskLoadError } from "./task-load-errors";
import type { TaskStreamController } from "./task-stream-controller";

export type TaskStreamControllerFactory = (
  input: Required<HostTaskStreamInput>,
) => TaskStreamController;

/** The task stream controllers of the host connection of this tree. */
export const useHostTaskStreamControllerFactory = (): TaskStreamControllerFactory => {
  const host = useHostConnection();
  const { listSessionTaskIds, removeTaskSessions } = useAgentSessionsContext();
  return useMemo<TaskStreamControllerFactory>(
    () => (input) =>
      createHostTaskStreamController(host, { listSessionTaskIds, removeTaskSessions }, input),
    [host, listSessionTaskIds, removeTaskSessions],
  );
};

/** How the start of one controller ended. A controller that stops before its start ends is stopped. */
export type TaskStreamStart = "started" | "unavailable" | "stopped";

type HostTaskStreamEvents = {
  /** The stream fell behind. The description tells why. */
  onDegraded: (description: string) => void;
  /** A snapshot could not reconcile some open workspaces. The description has one line for each. */
  onWorkspaceFailures: (description: string) => void;
  /** The stream could not start. */
  onUnavailable: (cause: unknown) => void;
  onSnapshotStarted?: (workspace: WorkspaceRef) => void;
  onSnapshotFinished?: (workspace: WorkspaceRef, succeeded: boolean) => void;
  /** Runs before the stream releases the task data of a workspace that closed. */
  onWorkspaceReleased?: (workspace: WorkspaceRef) => void;
  /**
   * Runs before each controller starts. The function that it returns receives how the start of
   * that controller ended.
   */
  trackStart?: () => (start: TaskStreamStart) => void;
};

type OpenWorkspace = Pick<WorkspaceRecord, "workspaceId" | "workspaceName" | "checkouts">;

const describeWorkspaceFailures = (
  failures: ReadonlyMap<WorkspaceRef, unknown>,
  openWorkspaces: readonly OpenWorkspace[],
): string =>
  [...failures]
    .map(([{ workspaceId }, error]) => {
      const workspace = openWorkspaces.find((entry) => entry.workspaceId === workspaceId);
      const location = checkoutForRunner(workspace)?.repoPath;
      const name = workspace?.workspaceName ?? workspaceId;
      return `${location ? `${name} (${location})` : name}: ${summarizeTaskLoadError({ error })}`;
    })
    .join("\n");

/**
 * Runs the task stream of the host connection. Task changes from this client, other clients, and
 * agents then reach the cached task lists, documents, and session lists of the open workspaces.
 * The task lists of all open workspaces stay cached, so a workspace switch shows its list at once.
 * No project has no tasks, so the stream leaves it out. A workspace that closes drops its cached task data. The events read their latest callbacks, so
 * a new callback does not restart the stream. Returns the identities of the open workspaces.
 */
export function useHostTaskStream({
  openWorkspaces,
  activeWorkspaceId,
  createController,
  events,
}: {
  openWorkspaces: readonly OpenWorkspace[];
  activeWorkspaceId: string | null;
  createController: TaskStreamControllerFactory;
  events: HostTaskStreamEvents;
}): readonly WorkspaceRef[] {
  const queryClient = useQueryClient();
  const openWorkspaceRefs = useOpenWorkspaceTaskLists({
    openWorkspaces,
    activeWorkspaceId,
  });
  const openWorkspaceRefsRef = useRef(openWorkspaceRefs);
  const openWorkspacesRef = useRef(openWorkspaces);
  const activeScope = useMemo<WorkspaceRef | null>(
    () =>
      activeWorkspaceId && hasTaskBoard({ workspaceId: activeWorkspaceId })
        ? { workspaceId: activeWorkspaceId }
        : null,
    [activeWorkspaceId],
  );
  const activeWorkspaceRef = useRef(activeScope);
  const eventsRef = useRef(events);
  useLayoutEffect(() => {
    openWorkspaceRefsRef.current = openWorkspaceRefs;
    openWorkspacesRef.current = openWorkspaces;
    activeWorkspaceRef.current = activeScope;
    eventsRef.current = events;
  }, [activeScope, events, openWorkspaceRefs, openWorkspaces]);

  const controllerRef = useRef<TaskStreamController | null>(null);
  const previousOpenWorkspaceRefsRef = useRef<readonly WorkspaceRef[]>([]);
  useEffect(() => {
    const open = new Set(openWorkspaceRefs.map(workspaceScopeKey));
    for (const workspace of previousOpenWorkspaceRefsRef.current) {
      if (open.has(workspaceScopeKey(workspace))) continue;
      eventsRef.current.onWorkspaceReleased?.(workspace);
      void controllerRef.current?.releaseWorkspace(workspace);
    }
    previousOpenWorkspaceRefsRef.current = openWorkspaceRefs;
  }, [openWorkspaceRefs]);

  useEffect(() => {
    let active = true;
    const settleStart = eventsRef.current.trackStart?.();
    const controller = createController({
      queryClient,
      getOpenWorkspaces: () => openWorkspaceRefsRef.current,
      getActiveWorkspace: () => activeWorkspaceRef.current,
      getWorkspace: (workspaceId) =>
        openWorkspacesRef.current.find((entry) => entry.workspaceId === workspaceId) ?? null,
      onDegraded: (error) => eventsRef.current.onDegraded(summarizeTaskLoadError({ error })),
      onSnapshotStarted: (workspace) => eventsRef.current.onSnapshotStarted?.(workspace),
      onSnapshotFinished: (workspace, succeeded) =>
        eventsRef.current.onSnapshotFinished?.(workspace, succeeded),
      onWorkspaceFailures: (failures) =>
        eventsRef.current.onWorkspaceFailures(
          describeWorkspaceFailures(failures, openWorkspacesRef.current),
        ),
    });
    controllerRef.current = controller;
    void controller.start().then(
      () => {
        if (active) settleStart?.("started");
      },
      (cause: unknown) => {
        if (!active) return;
        settleStart?.("unavailable");
        eventsRef.current.onUnavailable(cause);
      },
    );
    return () => {
      active = false;
      settleStart?.("stopped");
      controllerRef.current = null;
      void controller.stop();
    };
  }, [createController, queryClient]);

  return openWorkspaceRefs;
}
