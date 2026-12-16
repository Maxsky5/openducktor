import type { RunnerId, RunnersListResult } from "@openducktor/contracts";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import {
  browserToolScreenshotPaths,
  resolveLocalImageFilePath,
} from "@openducktor/frontend-core/sessions/messages/local-image-path";
import { extractToolCallImages } from "@openducktor/frontend-core/sessions/messages/tool-images";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { type QueryClient, QueryClientContext } from "@tanstack/react-query";
import { useContext, useEffect, useMemo, useState } from "react";
import { localImageQueryKeys, localImageQueryOptions } from "@/state/queries/local-images";
import { AGENT_CHAT_ROW_WINDOW_SIZE } from "./agent-chat-row-windows";
import type { ToolRunWindowRows } from "./agent-chat-tool-run-layout";

/** Maximum wait before revealing the initial transcript frame if a host image read is slow. */
const INITIAL_IMAGE_GATE_TIMEOUT_MS = 600;
/** Cap on initial tail images awaited before first frame. */
const MAX_GATED_TAIL_IMAGES = 24;
/** Cap on total unique local images background-prefetched for an open session. */
const MAX_SESSION_PREFETCH_IMAGES = 48;

const EMPTY_PATHS: readonly string[] = [];
const MARKDOWN_IMAGE_DESTINATION = /!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))/g;

type CachedMessageImagePaths = {
  readonly workingDirectory: string | null;
  readonly paths: readonly string[];
};

const pathsByMessage = new WeakMap<AgentChatMessage, CachedMessageImagePaths>();

const extractMessageLocalImagePaths = (
  message: AgentChatMessage,
  workingDirectory: string | null,
): readonly string[] => {
  const cached = pathsByMessage.get(message);
  if (cached && cached.workingDirectory === workingDirectory) return cached.paths;

  const paths: string[] = [];
  if (message.role === "tool" && message.meta?.kind === "tool") {
    for (const image of extractToolCallImages(message.meta, workingDirectory)) {
      if (image.kind === "local_file" && !image.pending) {
        paths.push(image.path);
      }
    }
    for (const screenshotPath of browserToolScreenshotPaths(message.meta.output)) {
      paths.push(screenshotPath);
    }
  } else if (message.role === "assistant" && message.content.includes("![")) {
    MARKDOWN_IMAGE_DESTINATION.lastIndex = 0;
    for (
      let match = MARKDOWN_IMAGE_DESTINATION.exec(message.content);
      match !== null;
      match = MARKDOWN_IMAGE_DESTINATION.exec(message.content)
    ) {
      const destination = match[1] ?? match[2];
      if (!destination) continue;
      const resolved = resolveLocalImageFilePath(destination, workingDirectory);
      if (resolved !== null) paths.push(resolved);
    }
  }

  const result = paths.length > 0 ? paths : EMPTY_PATHS;
  pathsByMessage.set(message, { workingDirectory, paths: result });
  return result;
};

const collectUniquePaths = (
  windowRows: ToolRunWindowRows,
  startIndex: number,
  endExclusive: number,
  workingDirectory: string | null,
  limit: number,
  exclude?: ReadonlySet<string>,
): string[] => {
  const seen = new Set<string>(exclude);
  const collected: string[] = [];
  const visitRow = (row: AgentChatTranscriptRow): boolean => {
    if (row.kind !== "message") return false;
    for (const path of extractMessageLocalImagePaths(row.message, workingDirectory)) {
      if (seen.has(path)) continue;
      seen.add(path);
      collected.push(path);
      if (collected.length >= limit) return true;
    }
    return false;
  };

  for (let index = startIndex; index < endExclusive; index += 1) {
    const row = windowRows.rows[index];
    if (!row) continue;
    const run = windowRows.runs.get(row.key);
    if (run) {
      for (const runRow of run.rows) {
        if (visitRow(runRow)) return collected;
      }
    } else if (visitRow(row)) {
      return collected;
    }
  }
  return collected;
};

const hasUncachedImage = (
  queryClient: QueryClient,
  runnerId: RunnerId,
  paths: readonly string[],
): boolean =>
  paths.some((path) => {
    const state = queryClient.getQueryState(localImageQueryKeys.image(runnerId, path));
    return state?.status !== "success" && state?.status !== "error";
  });

export type TranscriptLocalImagesPrefetch = {
  readonly waiting: boolean;
};

/**
 * Prefetches local images referenced by the session's initial tail window before the first paint
 * (bounded by a 600 ms cap so slow remote hosts never block reading text), then warms earlier
 * turns in the background so scrolling up paints without skeletons or layout shifts.
 */
export function useTranscriptLocalImagesPrefetch({
  windowRows,
  runnerId,
  workingDirectory,
  loadKey,
}: {
  windowRows: ToolRunWindowRows;
  runnerId: RunnerId | null;
  workingDirectory: string | null;
  loadKey: string | null;
}): TranscriptLocalImagesPrefetch {
  const queryClient = useContext(QueryClientContext);
  const [settledLoadKey, setSettledLoadKey] = useState<string | null>(null);
  // Match `MarkdownLocalImage`'s embedded runner fallback so historical sessions still prefetch.
  const effectiveRunnerId =
    runnerId ??
    queryClient
      ?.getQueryData<RunnersListResult>(runnerQueryKeys.list)
      ?.runners.find((entry) => entry.embedded)?.runnerId ??
    null;

  const tailStart = Math.max(0, windowRows.rows.length - AGENT_CHAT_ROW_WINDOW_SIZE);
  const tailPaths = useMemo(
    () =>
      effectiveRunnerId && queryClient
        ? collectUniquePaths(
            windowRows,
            tailStart,
            windowRows.rows.length,
            workingDirectory,
            MAX_GATED_TAIL_IMAGES,
          )
        : EMPTY_PATHS,
    [effectiveRunnerId, queryClient, tailStart, windowRows, workingDirectory],
  );

  const earlierPaths = useMemo(() => {
    if (!effectiveRunnerId || !queryClient || tailStart === 0) return EMPTY_PATHS;
    const budget = MAX_SESSION_PREFETCH_IMAGES - tailPaths.length;
    if (budget <= 0) return EMPTY_PATHS;
    return collectUniquePaths(
      windowRows,
      0,
      tailStart,
      workingDirectory,
      budget,
      new Set(tailPaths),
    );
  }, [effectiveRunnerId, queryClient, tailPaths, tailStart, windowRows, workingDirectory]);

  const uncachedTail =
    loadKey !== null &&
    settledLoadKey !== loadKey &&
    effectiveRunnerId !== null &&
    queryClient !== undefined &&
    tailPaths.length > 0 &&
    hasUncachedImage(queryClient, effectiveRunnerId, tailPaths);

  // Latch the gate closed once a load key renders rows without waiting, so later streamed images
  // prefetch in the background instead of hiding the visible transcript.
  const revealedWithoutGate = loadKey !== null && windowRows.rows.length > 0 && !uncachedTail;
  if (revealedWithoutGate && settledLoadKey !== loadKey) {
    setSettledLoadKey(loadKey);
  }

  // Keep the reveal deadline tied to the load key so streaming updates never push it back.
  useEffect(() => {
    if (!uncachedTail || loadKey === null) return;
    const timer = globalThis.setTimeout(() => {
      setSettledLoadKey(loadKey);
    }, INITIAL_IMAGE_GATE_TIMEOUT_MS);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [loadKey, uncachedTail]);

  useEffect(() => {
    if (!queryClient || !effectiveRunnerId || loadKey === null) return;
    if (tailPaths.length === 0) return;

    const pending = tailPaths.filter((path) => {
      const state = queryClient.getQueryState(localImageQueryKeys.image(effectiveRunnerId, path));
      return state?.status !== "success" && state?.status !== "error";
    });
    if (pending.length === 0) return;

    let cancelled = false;
    void Promise.allSettled(
      pending.map((path) =>
        queryClient.prefetchQuery(localImageQueryOptions(effectiveRunnerId, path)),
      ),
    ).then(() => {
      if (!cancelled) setSettledLoadKey(loadKey);
    });

    return () => {
      cancelled = true;
    };
  }, [effectiveRunnerId, loadKey, queryClient, tailPaths]);

  // Warm earlier turns right after the initial tail window settles so scrolling up has 0 skeletons.
  useEffect(() => {
    if (uncachedTail || !queryClient || !effectiveRunnerId || earlierPaths.length === 0) return;
    const pending = earlierPaths.filter((path) => {
      const state = queryClient.getQueryState(localImageQueryKeys.image(effectiveRunnerId, path));
      return state?.status !== "success" && state?.status !== "error";
    });
    if (pending.length === 0) return;

    for (const path of pending) {
      void queryClient.prefetchQuery(localImageQueryOptions(effectiveRunnerId, path));
    }
  }, [earlierPaths, effectiveRunnerId, queryClient, uncachedTail]);

  return { waiting: uncachedTail };
}
