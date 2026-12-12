import type { WorkspaceRecord } from "@openducktor/contracts";
import { useMemo } from "react";
import {
  WorkspaceCheckoutMissingError,
  type WorkspaceCheckoutRef,
  workspaceCheckoutRef,
} from "./workspace-runner";

/**
 * The checkout of a workspace, or null without a workspace or checkout. It gives the same object
 * while the workspace ID and the checkout object stay the same, so a consumer can use it as a
 * dependency.
 */
export const useWorkspaceCheckout = (
  workspace: Pick<WorkspaceRecord, "workspaceId" | "checkout"> | null | undefined,
): WorkspaceCheckoutRef | null => {
  const workspaceId = workspace?.workspaceId ?? null;
  const checkout = workspace?.checkout ?? null;
  return useMemo(
    () => (workspaceId === null ? null : workspaceCheckoutRef({ workspaceId, checkout })),
    [checkout, workspaceId],
  );
};

/** The checkout of a workspace for a view that needs it. It throws when the workspace has none. */
export const useRequiredWorkspaceCheckout = (
  workspace: Pick<WorkspaceRecord, "workspaceId" | "workspaceName" | "checkout">,
): WorkspaceCheckoutRef => {
  const checkout = useWorkspaceCheckout(workspace);
  if (checkout === null) throw new WorkspaceCheckoutMissingError(workspace.workspaceName);
  return checkout;
};
