import { toAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import { useMemo } from "react";
import { type RawRouteParams, routeParam } from "./route-params";
import { readRouteSessionIdentity } from "./session-route-params";

/**
 * Extra route context for mobile terminal views beyond the work owner already parsed by
 * `WorkOwnerScreen`. Carries the originating task session and any read-only restriction.
 */
export type TerminalRouteContext = Readonly<{
  originSession: AgentSessionIdentity | null;
  readOnly: boolean;
}>;

export type TerminalRouteOwner =
  | { workspaceId: string; taskId: string }
  | (AgentSessionIdentity & { workspaceId: string });

export type TerminalRouteParams = (
  | {
      workspaceId: string;
      taskId: string;
      originRunnerId?: string;
      originExternalSessionId?: string;
      originRuntimeKind?: AgentSessionIdentity["runtimeKind"];
      originWorkingDirectory?: string;
    }
  | (AgentSessionIdentity & { workspaceId: string })
) & { readOnly?: "1" };

export const readTerminalRouteContext = (raw: RawRouteParams): TerminalRouteContext => {
  const parsedOrigin = readRouteSessionIdentity({
    runnerId: raw["originRunnerId"],
    externalSessionId: raw["originExternalSessionId"],
    runtimeKind: raw["originRuntimeKind"],
    workingDirectory: raw["originWorkingDirectory"],
  });
  return {
    originSession: parsedOrigin.ok ? parsedOrigin.identity : null,
    readOnly: routeParam(raw["readOnly"]) === "1",
  };
};

/**
 * Memoizes `readTerminalRouteContext` on the primitive route fields so Expo Router's fresh
 * `useLocalSearchParams()` object does not invalidate downstream memos on every render.
 */
export const useTerminalRouteContext = (raw: RawRouteParams): TerminalRouteContext => {
  const originRunnerId = routeParam(raw["originRunnerId"]);
  const originExternalSessionId = routeParam(raw["originExternalSessionId"]);
  const originRuntimeKind = routeParam(raw["originRuntimeKind"]);
  const originWorkingDirectory = routeParam(raw["originWorkingDirectory"]);
  const readOnly = routeParam(raw["readOnly"]);
  return useMemo(
    () =>
      readTerminalRouteContext({
        originRunnerId: originRunnerId ?? undefined,
        originExternalSessionId: originExternalSessionId ?? undefined,
        originRuntimeKind: originRuntimeKind ?? undefined,
        originWorkingDirectory: originWorkingDirectory ?? undefined,
        readOnly: readOnly ?? undefined,
      }),
    [originRunnerId, originExternalSessionId, originRuntimeKind, originWorkingDirectory, readOnly],
  );
};

/** Builds terminal route params from a work owner and optional originating session context. */
export const buildTerminalRouteParams = (
  owner: TerminalRouteOwner,
  context?: {
    originSession?: AgentSessionIdentity | null | undefined;
    readOnly?: boolean | undefined;
  },
): TerminalRouteParams => {
  if ("taskId" in owner) {
    const params: Extract<TerminalRouteParams, { taskId: string }> = {
      workspaceId: owner.workspaceId,
      taskId: owner.taskId,
    };
    const origin = context?.originSession;
    if (origin) {
      params.originRunnerId = origin.runnerId;
      params.originExternalSessionId = origin.externalSessionId;
      params.originRuntimeKind = origin.runtimeKind;
      params.originWorkingDirectory = origin.workingDirectory;
    }
    if (context?.readOnly) params.readOnly = "1";
    return params;
  }
  const params: Exclude<TerminalRouteParams, { taskId: string }> = {
    workspaceId: owner.workspaceId,
    ...toAgentSessionIdentity(owner),
  };
  if (context?.readOnly) params.readOnly = "1";
  return params;
};
