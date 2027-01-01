import type { WorkspaceProcessList } from "@openducktor/contracts";
import { type ReactElement } from "react";
import { useQueries } from "@tanstack/react-query";
import { workspaceProcessesQueryOptions } from "@openducktor/frontend-core/queries/workspace-processes";
import { type ProcessesActions, useProcessesActions } from "./processes-context";
import { PortsPopover } from "./ports-popover";
import { taskServerLinks } from "./processes-view";

type TaskServerPortsMenuProps = {
  taskId: string | null;
  runnerId?: string | null | undefined;
  className?: string;
};

/**
 * The web ports of a task as one small button with their count, for a header with little space.
 * The button opens a list of the ports, and each one opens its URL. Nothing shows without a port.
 */
export function TaskServerPortsMenu({
  taskId,
  runnerId,
  className,
}: TaskServerPortsMenuProps): ReactElement | null {
  const actions = useProcessesActions();
  const workspaceId = actions?.activeWorkspaceId;
  if (!actions || !taskId || !workspaceId) return null;
  return (
    <ServerPortsMenu
      actions={actions}
      workspaceId={workspaceId}
      taskId={taskId}
      runnerId={runnerId}
      className={className}
    />
  );
}

function ServerPortsMenu({
  actions,
  workspaceId,
  taskId,
  runnerId,
  className,
}: {
  actions: ProcessesActions;
  workspaceId: string;
  taskId: string;
  runnerId: string | null | undefined;
  className: string | undefined;
}) {
  const runners = actions.runners.filter((r) => !runnerId || r.runnerId === runnerId);
  const queries = useQueries({
    queries: runners.map((r) => ({
      ...workspaceProcessesQueryOptions(r.runnerId),
      enabled: false,
      select: (list: WorkspaceProcessList) => taskServerLinks(list, workspaceId, taskId),
    })),
  });
  const items = runners.flatMap((runner, i) =>
    (queries[i]?.data ?? []).map((link) => ({
      key: runner.runnerId + link.url,
      port: link.port,
      detail: actions.showRunner ? runner.displayName + " · " + link.name : link.name,
      url: link.url,
      title: `Open ${link.url} · ${actions.showRunner ? runner.displayName + " · " : ""}${link.name}`,
      runner,
    })),
  );
  return (
    <PortsPopover
      items={items}
      listLabel="Ports of this task"
      className={className}
      onOpenUrl={(url, item) => actions.openUrl(item.runner, url, workspaceId)}
    />
  );
}
