import type { WorkspaceRef } from "@openducktor/contracts";
import { hasTaskBoard } from "@openducktor/frontend-core/workspaces/workspace-functions";

/** The Tasks tab shows the board of the selected workspace, so it does not show for No project. */
export const isHiddenTab = (routeName: string, workspace: WorkspaceRef | null): boolean =>
  routeName === "(tasks)" && workspace !== null && !hasTaskBoard(workspace);

/** The key of the Sessions tab while the open tab is hidden, or null. */
export const replacementOfHiddenTab = (
  { routes, index }: { routes: readonly { key: string; name: string }[]; index: number },
  workspace: WorkspaceRef | null,
): string | null => {
  const open = routes[index];
  if (!open || !isHiddenTab(open.name, workspace)) return null;
  return routes.find(({ name }) => name === "(sessions)")?.key ?? null;
};
