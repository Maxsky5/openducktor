import {
  REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY,
  resolveRuntimeProfileId,
  type AgentSessionScope,
  type AgentChatRef,
  type HandoffLink,
} from "@openducktor/contracts";
import type { AgentSessionHistoryMessage, PolicyBoundSessionRef } from "@openducktor/core";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useRemoteHostCapability } from "../../connection/use-host-capability";
import {
  agentChatKey,
  agentSessionIdentityKey,
  matchesAgentSessionIdentity,
  handoffLinkIdentities,
} from "../../lib/agent-session-identity";
import { formatRuntimeHandoffLabels } from "../../lib/runtime-profile-labels";
import {
  runtimeSessionHistoryRefQueryOptions,
  sessionHistoryPageQueryOptions,
  sessionHistoryQueryOptions,
} from "../../queries/agent-session-history";
import { skippedQueryOptions } from "../../queries/skipped-query";
import { settingsSnapshotQueryOptions } from "../../queries/workspace";
import {
  useAgentOperationsContext,
  useHostRuntimeProfiles,
  useHostRuntimeStatusContext,
} from "../session-contexts";
import { useSubagentInventory } from "../../queries/subagents";
import { useSubagentRuns } from "../subagent-live";
import { projectManagedSubagents } from "./managed-subagents";
import { createReadonlyTranscriptSession } from "../readonly-transcript/readonly-transcript-session";
import { buildSessionErrorNoticeMessage } from "../agent-orchestrator/support/session-notice-messages";
import { createSessionMessagesState } from "../agent-orchestrator/support/messages";
import type {
  AgentChatMessage,
  AgentSessionIdentity,
  RuntimeHandoffDirection,
} from "../../types/agent-orchestrator";
import type { AgentChatTranscriptSession } from "./agent-chat-transcript.types";

const NO_LINKS: readonly HandoffLink[] = [];
const HANDOFF_SEGMENT_PAGE_LIMIT = 2000;
const HANDOFF_SEGMENT_PAGE_MAX_BYTES = 4 * 1024 * 1024;
type SegmentHistoryRead = {
  readonly messages: AgentSessionHistoryMessage[] | undefined;
  readonly hasEarlier: boolean;
  readonly error: Error | null;
};
const collectHistoryReads = (
  results: readonly {
    data: AgentSessionHistoryMessage[] | undefined;
    error: Error | null;
  }[],
): SegmentHistoryRead[] =>
  results.map(({ data, error }) => ({ messages: data, hasEarlier: false, error }));
const collectPagedHistoryReads = (
  results: readonly {
    data: { messages: AgentSessionHistoryMessage[]; hasEarlier: boolean } | undefined;
    error: Error | null;
  }[],
): SegmentHistoryRead[] =>
  results.map(({ data, error }) => ({
    messages: data?.messages,
    hasEarlier: data?.hasEarlier ?? false,
    error,
  }));

type SegmentLabels = {
  sourceLabel: string;
  sourceProfileName: string;
  sourceRemoved: boolean;
  destinationLabel: string;
};

const skippedRemovedSegmentRefQueryOptions = (segmentKey: string) =>
  skippedQueryOptions<PolicyBoundSessionRef>({
    queryKey: ["runtime-session-history-ref", "removed-profile", segmentKey] as const,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });

type ResolvedSegmentRef = {
  readonly link: HandoffLink;
  readonly ref: PolicyBoundSessionRef | undefined;
  readonly error: Error | null | undefined;
};

const serializeSegmentLabels = (
  segments: readonly HandoffLink[],
  profiles: ReturnType<typeof useHostRuntimeProfiles>,
): string => {
  if (segments.length === 0) return "";
  return JSON.stringify(
    segments.map((link): SegmentLabels => {
      const { source, destination } = formatRuntimeHandoffLabels({
        fromKind: link.from.runtimeKind,
        fromProfileId: link.from.runtimeProfileId,
        toKind: link.to.runtimeKind,
        toProfileId: link.to.runtimeProfileId,
        profiles,
      });
      return {
        sourceLabel: source.label,
        sourceProfileName: source.profileName,
        sourceRemoved: source.removed,
        destinationLabel: destination.label,
      };
    }),
  );
};

const buildEarlierHandoffSegments = ({
  refs,
  readyRefs,
  history,
  segmentLabels,
  workspaceId,
  timestamp,
}: {
  refs: readonly ResolvedSegmentRef[];
  readyRefs: readonly PolicyBoundSessionRef[];
  history: readonly SegmentHistoryRead[];
  segmentLabels: readonly SegmentLabels[];
  workspaceId: string | null;
  timestamp: string;
}): { items: AgentChatMessage[]; version: number } | null => {
  if (refs.length === 0) return null;
  const items: AgentChatMessage[] = [];
  let version = 0;
  const available = new Map(
    readyRefs.map((ref, index) => [agentSessionIdentityKey(ref), history[index]]),
  );
  for (let index = 0; index < refs.length; index += 1) {
    const { link, ref, error: refError } = refs[index]!;
    const { from } = handoffLinkIdentities(link);
    const segmentKey = agentSessionIdentityKey(from);
    const read = available.get(segmentKey);
    const error = refError ?? read?.error;
    const labels = segmentLabels[index];
    const source = labels?.sourceLabel ?? link.from.runtimeKind;
    const sourceProfileName = labels?.sourceProfileName ?? source;
    const sourceRemoved = labels?.sourceRemoved ?? false;
    const destination = labels?.destinationLabel ?? link.to.runtimeKind;
    // Wait for each segment read to settle before inserting its handoff divider.
    if (!sourceRemoved && !read?.messages && !error) continue;
    const contextNote =
      link.partialHistory || read?.hasEarlier ? "Some earlier context was omitted." : undefined;
    if (sourceRemoved) {
      items.push(
        buildSessionErrorNoticeMessage(
          timestamp,
          `Earlier ${source} history is unavailable because runtime profile '${sourceProfileName}' was removed.`,
          `${segmentKey}:profile-removed`,
        ),
      );
      version++;
    } else if (read?.messages) {
      const earlier = createReadonlyTranscriptSession({
        ...from,
        history: read.messages,
        sessionScope: ref?.sessionScope ?? null,
      });
      version += earlier.messages.version;
      for (const message of earlier.messages.items) {
        const item = {
          ...message,
          id: `${segmentKey}:${message.id}`,
          sourceRuntimeKind: link.from.runtimeKind,
        };
        if (item.meta?.kind === "assistant" && item.meta.forkPoint) {
          item.meta = { ...item.meta };
          delete item.meta.forkPoint;
        } else if (item.meta?.kind === "tool") {
          item.meta = { ...item.meta, sourceSession: from };
        } else if (item.meta?.kind === "subagent") {
          item.meta = {
            ...item.meta,
            sourceSession: { ...from, sessionScope: ref?.sessionScope ?? null },
          };
        } else if (item.meta?.kind === "image_generation" && workspaceId) {
          item.meta = { ...item.meta, sourceSession: { ...from, workspaceId } };
        }
        items.push(item);
      }
    } else if (error) {
      items.push(
        buildSessionErrorNoticeMessage(
          timestamp,
          `Could not load earlier ${source} history. ${error.message}`,
          `${segmentKey}:history-error`,
        ),
      );
      version++;
    }
    const direction: RuntimeHandoffDirection = {
      from: link.from.runtimeKind,
      to: link.to.runtimeKind,
    };
    if (link.from.runtimeProfileId !== undefined) {
      direction.fromProfileId = link.from.runtimeProfileId;
    }
    if (link.to.runtimeProfileId !== undefined) {
      direction.toProfileId = link.to.runtimeProfileId;
    }
    items.push({
      id: `runtime-handoff:${segmentKey}`,
      role: "system",
      content: `${source} to ${destination}${contextNote ? `. ${contextNote}` : ""}`,
      timestamp,
      timestampIsApproximate: true,
      meta: {
        kind: "session_notice",
        tone: "info",
        reason: "runtime_handoff",
        title: "Handoff",
        direction,
        contextNote,
      },
    });
  }
  return items.length > 0 ? { items, version } : null;
};

const resolveActiveHandoffSegments = (
  session: HandoffTranscriptSource | null,
  links: readonly HandoffLink[] | undefined,
) => {
  const last = links?.at(-1);
  const hasEarlierHandoffLinks = Boolean(
    session &&
    last &&
    links &&
    links.length > 0 &&
    matchesAgentSessionIdentity(session, handoffLinkIdentities(last).to),
  );
  // Defer fetching earlier handoff segments while the active segment still has unloaded pages.
  const segments =
    hasEarlierHandoffLinks && !session?.historyPagination?.hasEarlier
      ? (links ?? NO_LINKS)
      : NO_LINKS;
  return { hasEarlierHandoffLinks, segments };
};

const buildSegmentRefQueries = ({
  segments,
  workspaceId,
  scope,
  profilesById,
  queryClient,
}: {
  segments: readonly HandoffLink[];
  workspaceId: string | null;
  scope: AgentSessionScope | null;
  profilesById: ReturnType<typeof useHostRuntimeStatusContext>["profilesById"];
  queryClient: ReturnType<typeof useQueryClient>;
}) => {
  if (!workspaceId || !scope) return [];
  return segments.map((link) => {
    const { from } = handoffLinkIdentities(link);
    const fromProfileId = resolveRuntimeProfileId(from.runtimeKind, from.runtimeProfileId);
    if (profilesById?.[fromProfileId]?.removed === true) {
      return skippedRemovedSegmentRefQueryOptions(agentSessionIdentityKey(from));
    }
    return runtimeSessionHistoryRefQueryOptions({ ...from, workspaceId, sessionScope: scope }, () =>
      queryClient.ensureQueryData(settingsSnapshotQueryOptions()),
    );
  });
};

const useEarlierSegmentHistory = ({
  readyRefs,
  useBoundedSegmentPages,
  readSessionHistory,
  readSessionHistoryPage,
  queryClient,
}: {
  readyRefs: readonly PolicyBoundSessionRef[];
  useBoundedSegmentPages: boolean;
  readSessionHistory: ReturnType<typeof useAgentOperationsContext>["readSessionHistory"];
  readSessionHistoryPage: ReturnType<typeof useAgentOperationsContext>["readSessionHistoryPage"];
  queryClient: ReturnType<typeof useQueryClient>;
}): SegmentHistoryRead[] => {
  const unpagedHistory = useQueries({
    queries: useBoundedSegmentPages
      ? []
      : readyRefs.map((ref) => sessionHistoryQueryOptions(ref, readSessionHistory, queryClient)),
    combine: collectHistoryReads,
  });
  const pagedHistory = useQueries({
    queries: useBoundedSegmentPages
      ? readyRefs.map((ref) =>
          sessionHistoryPageQueryOptions(
            {
              ...ref,
              limit: HANDOFF_SEGMENT_PAGE_LIMIT,
              maxBytes: HANDOFF_SEGMENT_PAGE_MAX_BYTES,
              includeSystemPrompt: false,
            },
            readSessionHistoryPage,
            queryClient,
          ),
        )
      : [],
    combine: collectPagedHistoryReads,
  });
  return useBoundedSegmentPages ? pagedHistory : unpagedHistory;
};

/** The parts of a session that the handoff transcript reads. */
type HandoffTranscriptSource = AgentSessionIdentity &
  Pick<AgentChatTranscriptSession, "messages" | "historyPagination">;

/** Adds the earlier native segments to the live projection of the active member. */
export const useRuntimeHandoffTranscript = <Session extends HandoffTranscriptSource>({
  session,
  workspaceId,
  scope,
  links,
  chat,
}: {
  session: Session | null;
  chat?: AgentChatRef | null | undefined;
  workspaceId: string | null;
  scope: AgentSessionScope | null;
  links: readonly HandoffLink[] | undefined;
}) => {
  const queryClient = useQueryClient();
  const { readSessionHistory, readSessionHistoryPage } = useAgentOperationsContext();
  const useBoundedSegmentPages = useRemoteHostCapability(REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY);
  const { profilesById } = useHostRuntimeStatusContext(session?.runnerId);
  const profiles = useHostRuntimeProfiles(session?.runnerId);
  const { hasEarlierHandoffLinks, segments } = resolveActiveHandoffSegments(session, links);
  const segmentLabelsKey = useMemo(
    () => serializeSegmentLabels(segments, profiles),
    [profiles, segments],
  );
  const segmentLabels = useMemo<SegmentLabels[]>(() => {
    if (!segmentLabelsKey) return [];
    // SAFETY: segmentLabelsKey is serialized directly above from SegmentLabels[].
    return JSON.parse(segmentLabelsKey) as SegmentLabels[];
  }, [segmentLabelsKey]);
  const refs = useQueries({
    queries: buildSegmentRefQueries({ segments, workspaceId, scope, profilesById, queryClient }),
    combine: (results): ResolvedSegmentRef[] =>
      segments.map((link, index) => ({
        link,
        ref: results[index]?.data,
        error: results[index]?.error,
      })),
  });
  const readyRefs = useMemo(() => refs.flatMap(({ ref }) => (ref ? [ref] : [])), [refs]);
  const history = useEarlierSegmentHistory({
    readyRefs,
    useBoundedSegmentPages,
    readSessionHistory,
    readSessionHistoryPage,
    queryClient,
  });
  const activeMessages = session?.messages;
  const timestamp = activeMessages?.items[0]?.timestamp ?? "1970-01-01T00:00:00.000Z";
  const earlierSegments = useMemo(
    () =>
      buildEarlierHandoffSegments({
        refs,
        readyRefs,
        history,
        segmentLabels,
        workspaceId,
        timestamp,
      }),
    [history, readyRefs, refs, segmentLabels, workspaceId, timestamp],
  );
  const messages = useMemo(() => {
    if (!earlierSegments || !activeMessages) return null;
    return createSessionMessagesState(
      activeMessages.externalSessionId,
      [...earlierSegments.items, ...activeMessages.items],
      earlierSegments.version + activeMessages.version,
    );
  }, [activeMessages, earlierSegments]);
  const parentKey = chat && agentChatKey(chat);
  const runnerId = session?.runnerId;
  const { links: childLinks } = useSubagentInventory(chat ?? null);
  const { runs } = useSubagentRuns(
    chat && session ? { runnerId: session.runnerId, workspaceId: chat.workspaceId } : null,
  );
  const base = messages ?? activeMessages;
  const projected = useMemo(() => {
    if (!parentKey || !base || !runnerId || !workspaceId) return base;
    return projectManagedSubagents(
      base,
      runs.filter((item) => agentChatKey(item.parent) === parentKey).map((item) => item.run),
      childLinks.filter((item) => agentChatKey(item.parent) === parentKey),
      { runnerId, workspaceId },
    );
  }, [base, childLinks, parentKey, runs, runnerId, workspaceId]);
  return useMemo<(Session & { hasEarlierHandoffSegments?: true }) | null>(() => {
    if (!session) return null;
    const nextMessages = projected && projected !== session.messages ? projected : null;
    const hasEarlier = Boolean(messages) || hasEarlierHandoffLinks;
    if (!nextMessages && !hasEarlier) return session;
    const next: Session & { hasEarlierHandoffSegments?: true } = nextMessages
      ? { ...session, messages: nextMessages }
      : { ...session };
    if (hasEarlier) {
      next.hasEarlierHandoffSegments = true;
    }
    return next;
  }, [hasEarlierHandoffLinks, messages, projected, session]);
};
