import {
  resolveRuntimeProfileId,
  type AgentSessionScope,
  type AgentChatRef,
  type HandoffLink,
} from "@openducktor/contracts";
import type { PolicyBoundSessionRef } from "@openducktor/core";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  agentChatKey,
  agentSessionIdentityKey,
  matchesAgentSessionIdentity,
  handoffLinkIdentities,
} from "../../lib/agent-session-identity";
import { formatRuntimeHandoffLabels } from "../../lib/runtime-profile-labels";
import {
  runtimeSessionHistoryRefQueryOptions,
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
const collectHistoryReads = <Data>(
  results: readonly { data: Data | undefined; error: Error | null }[],
) => results.map(({ data, error }) => ({ data, error }));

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

/** Adds the earlier native segments to the live projection of the active member. */
/** The parts of a session that the handoff transcript reads. */
type HandoffTranscriptSource = AgentSessionIdentity & Pick<AgentChatTranscriptSession, "messages">;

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
  const { readSessionHistory } = useAgentOperationsContext();
  const { profilesById } = useHostRuntimeStatusContext();
  const profiles = useHostRuntimeProfiles();
  const last = links?.at(-1);
  const segments =
    session && last && matchesAgentSessionIdentity(session, handoffLinkIdentities(last).to)
      ? (links ?? NO_LINKS)
      : NO_LINKS;
  const segmentLabelsKey = useMemo(
    () =>
      segments.length === 0
        ? ""
        : JSON.stringify(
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
          ),
    [profiles, segments],
  );
  const segmentLabels = useMemo<SegmentLabels[]>(() => {
    if (!segmentLabelsKey) return [];
    // SAFETY: segmentLabelsKey is serialized directly above from SegmentLabels[].
    return JSON.parse(segmentLabelsKey) as SegmentLabels[];
  }, [segmentLabelsKey]);
  const refs = useQueries({
    queries:
      workspaceId && scope
        ? segments.map((link) => {
            const { from } = handoffLinkIdentities(link);
            const fromProfileId = resolveRuntimeProfileId(from.runtimeKind, from.runtimeProfileId);
            if (profilesById?.[fromProfileId]?.removed === true) {
              return skippedRemovedSegmentRefQueryOptions(agentSessionIdentityKey(from));
            }
            return runtimeSessionHistoryRefQueryOptions(
              { ...from, workspaceId, sessionScope: scope },
              () => queryClient.ensureQueryData(settingsSnapshotQueryOptions()),
            );
          })
        : [],
    combine: (results) =>
      segments.map((link, index) => ({
        link,
        ref: results[index]?.data,
        error: results[index]?.error,
      })),
  });
  const readyRefs = useMemo(() => refs.flatMap(({ ref }) => (ref ? [ref] : [])), [refs]);
  const history = useQueries({
    queries: readyRefs.map((ref) =>
      sessionHistoryQueryOptions(ref, readSessionHistory, queryClient),
    ),
    combine: collectHistoryReads,
  });
  const activeMessages = session?.messages;
  const timestamp = activeMessages?.items[0]?.timestamp ?? "1970-01-01T00:00:00.000Z";
  const earlierSegments = useMemo(() => {
    if (!refs.length) return null;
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
      const contextNote = link.partialHistory ? "Some earlier context was omitted." : undefined;
      if (sourceRemoved) {
        items.push(
          buildSessionErrorNoticeMessage(
            timestamp,
            `Earlier ${source} history is unavailable because runtime profile '${sourceProfileName}' was removed.`,
            `${segmentKey}:profile-removed`,
          ),
        );
        version++;
      } else if (read?.data) {
        const earlier = createReadonlyTranscriptSession({
          ...from,
          history: read.data,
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
    return { items, version };
  }, [history, readyRefs, refs, segmentLabels, workspaceId, timestamp]);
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
  return useMemo<(Session & { hasEarlierHandoffSegments?: true }) | null>(
    () =>
      session && projected && projected !== session.messages
        ? {
            ...session,
            ...(messages && { hasEarlierHandoffSegments: true }),
            messages: projected,
          }
        : session,
    [messages, projected, session],
  );
};
