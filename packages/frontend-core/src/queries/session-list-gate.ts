import type { WorkspaceRef } from "@openducktor/contracts";
import { hasSavedLists } from "../workspaces/workspace-functions";
import { useIsNoProjectListed } from "./workspace";

type SessionListGate = { enabled?: false; placeholderData?: never[] };

const READS_HOST: SessionListGate = {};
const IS_EMPTY: SessionListGate = { enabled: false, placeholderData: [] };

/**
 * The last options of a query for a saved list of one workspace. Before its first use, No project
 * has no saved lists on the host, so its lists are empty and the query reads nothing.
 */
export const sessionListGate = (
  workspace: WorkspaceRef,
  isNoProjectListed: boolean,
): SessionListGate => (hasSavedLists(workspace, isNoProjectListed) ? READS_HOST : IS_EMPTY);

/** The gate of a view that reads the lists of one workspace. */
export const useSessionListGate = (workspace: WorkspaceRef): SessionListGate =>
  sessionListGate(workspace, useIsNoProjectListed());
