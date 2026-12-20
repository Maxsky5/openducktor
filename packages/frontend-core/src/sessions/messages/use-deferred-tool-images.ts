import type { AgentToolPart } from "@openducktor/contracts";
import { QueryClientContext, useQueries, type UseQueryResult } from "@tanstack/react-query";
import { use, useCallback, useMemo } from "react";
import { errorMessage } from "../../lib/errors";
import {
  resolveToolPartSession,
  sessionToolPartQueryOptions,
  type ToolPartSession,
} from "../../queries/agent-session-tool-part";
import { AgentOperationsContext } from "../session-contexts";
import {
  type DeferredToolImage,
  extractComputerUseDataUris,
  extractToolPartDataUris,
} from "./tool-images";
import { ToolPartSessionContext } from "./use-tool-part-details";

export type DeferredToolImageResolution =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly uri: string }
  | { readonly kind: "error"; readonly message: string };

export type DeferredToolImageResolutionMap = Readonly<Record<string, DeferredToolImageResolution>>;

export const EMPTY_DEFERRED_RESOLUTIONS: DeferredToolImageResolutionMap = {};

const EMPTY_QUERY_CONFIGS: readonly [] = [];

/**
 * Loads compact-history `AgentToolPart` records for deferred tool images using one query per
 * distinct `callId`. Cached tool parts resolve on the first render with no effect-driven mirror.
 * Returns a plain record so TanStack Query structural sharing preserves identity across ticks.
 * Must only be called when `QueryClientProvider` is mounted.
 */
export const useDeferredToolImages = (
  sources: readonly DeferredToolImage[],
  enabled: boolean,
  explicitSession?: ToolPartSession | null,
): DeferredToolImageResolutionMap => {
  const hasSources = sources.length > 0;
  // Subscribe to session and operations contexts only when deferred tool images actually exist.
  const contextSession =
    hasSources && explicitSession === undefined ? use(ToolPartSessionContext) : null;
  const operations = hasSources ? use(AgentOperationsContext) : null;
  const queryClient = use(QueryClientContext);
  const session = explicitSession ?? contextSession;
  const canRead = session !== null && operations !== null && queryClient !== undefined;

  const uniqueCalls = useMemo(() => {
    if (sources.length === 0) return [];
    const calls: { readonly callId: string; readonly meta: DeferredToolImage["meta"] }[] = [];
    const seen = new Set<string>();
    for (const source of sources) {
      if (seen.has(source.callId)) continue;
      seen.add(source.callId);
      calls.push({ callId: source.callId, meta: source.meta });
    }
    return calls;
  }, [sources]);

  const queryConfigs = useMemo(() => {
    if (!session || !operations || !queryClient || uniqueCalls.length === 0) {
      return EMPTY_QUERY_CONFIGS;
    }
    return uniqueCalls.map(({ meta }) => ({
      ...sessionToolPartQueryOptions(
        resolveToolPartSession(session, meta.sourceSession),
        meta,
        operations.readSessionToolPart,
        queryClient,
      ),
      enabled,
    }));
  }, [enabled, operations, queryClient, session, uniqueCalls]);

  const combine = useCallback(
    (results: readonly UseQueryResult<AgentToolPart, Error>[]) => {
      if (sources.length === 0) return EMPTY_DEFERRED_RESOLUTIONS;
      const resolved: Record<string, DeferredToolImageResolution> = {};
      if (!canRead) {
        for (const source of sources) {
          resolved[source.id] = {
            kind: "error",
            message: "Image preview unavailable in this view.",
          };
        }
        return resolved;
      }

      const resultByCallId = new Map<string, UseQueryResult<AgentToolPart, Error>>();
      for (let index = 0; index < uniqueCalls.length; index += 1) {
        const entry = uniqueCalls[index];
        const query = results[index];
        if (entry && query) resultByCallId.set(entry.callId, query);
      }

      const urisBySourceKey = new Map<string, ReadonlyMap<number, string>>();
      for (const source of sources) {
        const query = resultByCallId.get(source.callId);
        if (query?.isFetching) {
          resolved[source.id] = { kind: "loading" };
          continue;
        }
        if (query?.isError) {
          resolved[source.id] = { kind: "error", message: errorMessage(query.error) };
          continue;
        }
        if (query?.isSuccess) {
          const sourceKind = source.source ?? "result_content";
          const cacheKey = `${sourceKind}:${source.callId}`;
          let uris = urisBySourceKey.get(cacheKey);
          if (!uris) {
            uris =
              sourceKind === "computer_use"
                ? extractComputerUseDataUris(query.data.computerUse)
                : extractToolPartDataUris(query.data.resultContent);
            urisBySourceKey.set(cacheKey, uris);
          }
          const uri = uris.get(source.imageIndex);
          resolved[source.id] = uri
            ? { kind: "ready", uri }
            : { kind: "error", message: "Image attachment is no longer available." };
          continue;
        }
        resolved[source.id] = { kind: "loading" };
      }
      return resolved;
    },
    [canRead, sources, uniqueCalls],
  );

  return useQueries({ queries: queryConfigs, combine });
};
