import { liveSessionRefKey, toLiveSessionRef } from "./live-session-ref";
import {
  type AgentSessionLivePendingApprovalRequest,
  type AgentSessionLivePendingQuestionRequest,
  type AgentSessionLiveRef,
  agentSessionLivePendingApprovalRequestSchema,
  agentSessionLivePendingQuestionRequestSchema,
} from "@openducktor/contracts";
import type { AgentPendingApprovalRequest, AgentPendingQuestionRequest } from "@openducktor/core";
import { HostValidationError } from "../../effect/host-errors";
import { refsEqual } from "./opencode-live-session-normalization";

export type OpenCodePendingRoute = {
  readonly occurrenceId: string;
  readonly nativeRequestId: string;
  readonly kind: "approval" | "question";
  readonly ref: AgentSessionLiveRef;
};

export type StagedOpenCodeRequest<
  Request extends AgentSessionLivePendingApprovalRequest | AgentSessionLivePendingQuestionRequest,
> = {
  readonly request: Request;
  readonly route: OpenCodePendingRoute;
};

type CreateOpenCodePendingRequestRouterInput = {
  readonly runtimeId: string;
  readonly nextOccurrenceId: () => string;
};

const nativeRouteKey = (
  ref: AgentSessionLiveRef,
  kind: OpenCodePendingRoute["kind"],
  nativeRequestId: string,
): string => `${liveSessionRefKey(ref)}\u0000${kind}\u0000${nativeRequestId}`;

export const createOpenCodePendingRequestRouter = ({
  runtimeId,
  nextOccurrenceId,
}: CreateOpenCodePendingRequestRouterInput) => {
  const routesByOccurrenceId = new Map<string, OpenCodePendingRoute>();
  const occurrenceIdByNativeKey = new Map<string, string>();

  const stageRoute = (
    ref: AgentSessionLiveRef,
    kind: OpenCodePendingRoute["kind"],
    nativeRequestId: string,
  ): OpenCodePendingRoute => {
    const key = nativeRouteKey(ref, kind, nativeRequestId);
    const occurrenceId = occurrenceIdByNativeKey.get(key) ?? nextOccurrenceId();
    return {
      occurrenceId,
      nativeRequestId,
      kind,
      ref: toLiveSessionRef(ref),
    };
  };

  return {
    stageApproval: (
      ref: AgentSessionLiveRef,
      request: AgentPendingApprovalRequest,
      delegated: boolean,
    ): StagedOpenCodeRequest<AgentSessionLivePendingApprovalRequest> => {
      const route = stageRoute(ref, "approval", request.requestId);
      const {
        metadata: _metadata,
        requestInstanceId: _requestInstanceId,
        ...publicRequest
      } = request;
      if (delegated) {
        delete publicRequest.persistentGrant;
        if (publicRequest.supportedReplyOutcomes)
          publicRequest.supportedReplyOutcomes = publicRequest.supportedReplyOutcomes.filter(
            (outcome) => outcome !== "approve_always",
          );
      }
      return {
        route,
        request: agentSessionLivePendingApprovalRequestSchema.parse({
          ...publicRequest,
          requestId: route.occurrenceId,
        }),
      };
    },
    stageQuestion: (
      ref: AgentSessionLiveRef,
      request: AgentPendingQuestionRequest,
    ): StagedOpenCodeRequest<AgentSessionLivePendingQuestionRequest> => {
      const route = stageRoute(ref, "question", request.requestId);
      const { requestInstanceId: _requestInstanceId, ...publicRequest } = request;
      return {
        route,
        request: agentSessionLivePendingQuestionRequestSchema.parse({
          ...publicRequest,
          requestId: route.occurrenceId,
        }),
      };
    },
    save: (
      staged: StagedOpenCodeRequest<
        AgentSessionLivePendingApprovalRequest | AgentSessionLivePendingQuestionRequest
      >,
    ): void => {
      routesByOccurrenceId.set(staged.route.occurrenceId, staged.route);
      occurrenceIdByNativeKey.set(
        nativeRouteKey(staged.route.ref, staged.route.kind, staged.route.nativeRequestId),
        staged.route.occurrenceId,
      );
    },
    findNative: (
      ref: AgentSessionLiveRef,
      nativeRequestId: string,
      kind: OpenCodePendingRoute["kind"],
    ): OpenCodePendingRoute | null => {
      const key = nativeRouteKey(ref, kind, nativeRequestId);
      const occurrenceId = occurrenceIdByNativeKey.get(key);
      if (!occurrenceId) {
        return null;
      }
      return routesByOccurrenceId.get(occurrenceId) ?? null;
    },
    /** The native ID of a request. A request that lost its route keeps its occurrence ID. */
    nativeRequestId: (occurrenceId: string): string =>
      routesByOccurrenceId.get(occurrenceId)?.nativeRequestId ?? occurrenceId,
    require: (
      ref: AgentSessionLiveRef,
      occurrenceId: string,
      kind: OpenCodePendingRoute["kind"],
    ): OpenCodePendingRoute => {
      const route = routesByOccurrenceId.get(occurrenceId);
      if (!route || route.kind !== kind || !refsEqual(route.ref, ref)) {
        throw new HostValidationError({
          field: "requestId",
          message: `Unknown or resolved OpenCode ${kind} occurrence '${occurrenceId}' for session '${ref.externalSessionId}'.`,
          details: { runtimeId, ref, occurrenceId, kind },
        });
      }
      return route;
    },
    complete: (route: OpenCodePendingRoute): boolean => {
      if (!routesByOccurrenceId.has(route.occurrenceId)) {
        return false;
      }
      routesByOccurrenceId.delete(route.occurrenceId);
      occurrenceIdByNativeKey.delete(nativeRouteKey(route.ref, route.kind, route.nativeRequestId));
      return true;
    },
    removeSession: (ref: AgentSessionLiveRef): void => {
      for (const [occurrenceId, route] of routesByOccurrenceId) {
        if (refsEqual(route.ref, ref)) {
          routesByOccurrenceId.delete(occurrenceId);
          occurrenceIdByNativeKey.delete(
            nativeRouteKey(route.ref, route.kind, route.nativeRequestId),
          );
        }
      }
    },
    removeMissingForSession: (
      ref: AgentSessionLiveRef,
      activeOccurrenceIds: ReadonlySet<string>,
    ): void => {
      for (const [occurrenceId, route] of routesByOccurrenceId) {
        if (refsEqual(route.ref, ref) && !activeOccurrenceIds.has(occurrenceId)) {
          routesByOccurrenceId.delete(occurrenceId);
          occurrenceIdByNativeKey.delete(
            nativeRouteKey(route.ref, route.kind, route.nativeRequestId),
          );
        }
      }
    },
    clear: (): void => {
      routesByOccurrenceId.clear();
      occurrenceIdByNativeKey.clear();
    },
  };
};

export type OpenCodePendingRequestRouter = ReturnType<typeof createOpenCodePendingRequestRouter>;
