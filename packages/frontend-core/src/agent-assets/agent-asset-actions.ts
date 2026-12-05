import type {
  AgentAssetDefinitionRef,
  AgentAssetKind,
  AgentAssetMcpSignInResult,
  AgentAssetSaveInput,
  AgentAssetSaveResult,
  RuntimeKind,
  WorkspaceRef,
} from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useHostClient } from "../connection/client-connection-react";
import { errorMessage } from "../lib/errors";
import { invalidateAgentAssetReads } from "./agent-asset-queries";
import { type AgentAssetCopy, listingRuntime } from "./agent-asset-rows";

export type AgentAssetDeleteFailure = { copy: AgentAssetCopy; message: string; conflict: boolean };

export type AgentAssetActions = {
  save: (input: Omit<AgentAssetSaveInput, "workspace">) => Promise<AgentAssetSaveResult>;
  deleteCopies: (copies: readonly AgentAssetCopy[]) => Promise<AgentAssetDeleteFailure[]>;
  setEnabled: (input: {
    definition: Omit<AgentAssetDefinitionRef, "revision">;
    kind: AgentAssetKind;
    enabled: boolean;
  }) => Promise<void>;
  signIn: (input: {
    runtimeKind: RuntimeKind;
    serverName: string;
    openUrl: (url: string) => Promise<void>;
  }) => Promise<AgentAssetMcpSignInResult>;
  /** Reads the assets of `kind` again, of one runtime when `runtimeKind` is given. */
  invalidateReads: (kind: AgentAssetKind, runtimeKind?: RuntimeKind) => Promise<void>;
};

const deleteEach = async (
  host: HostClient,
  workspace: WorkspaceRef | null,
  copies: readonly AgentAssetCopy[],
): Promise<AgentAssetDeleteFailure[]> => {
  const outcomes = await Promise.all(
    copies.map(async (copy): Promise<AgentAssetDeleteFailure | null> => {
      try {
        const result = await host.agentAssetDelete({
          workspace,
          definition: {
            runtimeKind: listingRuntime(copy),
            id: copy.definition.id,
            revision: copy.definition.revision,
          },
        });
        return result.status === "conflict"
          ? { copy, message: result.message, conflict: true }
          : null;
      } catch (cause) {
        return { copy, message: errorMessage(cause), conflict: false };
      }
    }),
  );
  return outcomes.filter((outcome) => outcome !== null);
};

const createAgentAssetActions = (
  host: HostClient,
  queryClient: QueryClient,
  workspace: WorkspaceRef | null,
): AgentAssetActions => ({
  save: (input) => host.agentAssetSave({ ...input, workspace }),
  deleteCopies: async (copies) => {
    const kind = copies[0]?.definition.kind;
    if (!kind) return [];
    try {
      return await deleteEach(host, workspace, copies);
    } finally {
      await invalidateAgentAssetReads(queryClient, kind);
    }
  },
  setEnabled: async ({ definition, enabled }) => {
    await host.agentAssetSetEnabled({ workspace, definition, enabled });
  },
  signIn: async ({ runtimeKind, serverName, openUrl }) => {
    const start = await host.agentAssetMcpSignIn({ workspace, runtimeKind, serverName });
    await openUrl(start.authorizationUrl);
    return await host.agentAssetMcpSignInResult({ attemptId: start.attemptId });
  },
  invalidateReads: (kind, runtimeKind) => invalidateAgentAssetReads(queryClient, kind, runtimeKind),
});

export const useAgentAssetActions = (workspace: WorkspaceRef | null): AgentAssetActions => {
  const host = useHostClient();
  const queryClient = useQueryClient();
  return useMemo(
    () => createAgentAssetActions(host, queryClient, workspace),
    [host, queryClient, workspace],
  );
};
