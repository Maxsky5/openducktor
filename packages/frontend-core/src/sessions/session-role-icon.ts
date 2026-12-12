import type { SessionAddress, SessionKey, WorkflowIcon } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { workflowCatalogQueryOptions } from "../queries/workflows";

/** The role of a task session address. A chat and a session ID name no role. */
export const sessionRoleOf = (address: SessionAddress | SessionKey): string | null =>
  address.kind === "task" && "role" in address ? address.role : null;

/**
 * The icon of a session role, from the workflow catalog that the app loads at start. It is
 * undefined for no role and for a role without an icon, so a client draws its generic agent icon.
 */
export const useRoleIconOf = (): ((role: string | null) => WorkflowIcon | undefined) => {
  const roles = useQuery({ ...workflowCatalogQueryOptions(), select: ({ roles }) => roles }).data;
  return useCallback(
    (role) => (role === null ? undefined : roles?.find(({ id }) => id === role)?.icon),
    [roles],
  );
};
