import {
  type LiveSubagentRun,
  type RunnerWorkspaceRef,
  type SubagentLink,
  type SubagentRun,
  type SubagentRunKey,
  readSubagentDelivery,
} from "@openducktor/contracts";
import {
  agentSessionScopeForChat,
  pendingSubagentRequestId,
  readSubagentStartReply,
} from "@openducktor/core";
import type { AgentChatMessage, SessionMessagesState } from "../../types/agent-orchestrator";
import type { ToolMeta } from "../messages/agent-chat-message-card-model.types";
import {
  createSubagentMessage,
  type SubagentMessage,
  type SubagentMeta,
} from "../agent-orchestrator/support/subagent-messages";
import { activeSideChatSession } from "../side-chat-model";
import { hashText } from "./transcript-version";

const runKey = ({ subagentId, runId }: SubagentRunKey): string =>
  "managed:" + JSON.stringify([subagentId, runId]);

const launchKeys = new WeakMap<ToolMeta, string>();
const deliveryKeys = new WeakMap<AgentChatMessage, string[] | null>();

function isRepresentedDelivery(message: AgentChatMessage, cards: ReadonlyMap<string, ManagedCard>) {
  if (message.role !== "user") return false;
  let keys = deliveryKeys.get(message);
  if (keys === undefined) {
    keys = readSubagentDelivery(message.content)?.map(runKey) ?? null;
    deliveryKeys.set(message, keys);
  }
  return keys !== null && keys.every((key) => cards.has(key));
}

function launchRunKey(
  tool: ToolMeta,
  runsByRequest: ReadonlyMap<string, string>,
): string | undefined {
  const cached = launchKeys.get(tool);
  if (cached) return cached;
  const receipt = readSubagentStartReply(tool);
  if (receipt) {
    const key = runKey(receipt.returned === "started" ? receipt : receipt.run);
    launchKeys.set(tool, key);
    return key;
  }
  const requestId = pendingSubagentRequestId(tool);
  if (requestId) return runsByRequest.get(requestId);
}

const statuses = {
  starting: "pending",
  delivery_unknown: "pending",
  unconfirmed: "pending",
  active: "running",
  waiting: "running",
  stopping: "running",
  cancelled: "cancelled",
  failed: "error",
  succeeded: "completed",
} as const satisfies Record<SubagentRun["status"], SubagentMeta["status"]>;

export function managedRunMessage(
  run: SubagentRun,
  controls?: RunnerWorkspaceRef,
): SubagentMessage {
  const id = runKey(run);
  return createSubagentMessage({
    timestamp: run.startedAt,
    meta: {
      kind: "subagent",
      partId: id,
      correlationKey: id,
      agent: run.title,
      description: run.title,
      status: statuses[run.status],
      startedAtMs: Date.parse(run.startedAt),
      ...(run.endedAt && { endedAtMs: Date.parse(run.endedAt) }),
      ...(run.problem && { error: run.problem.reason }),
      ...(run.preview && { responsePreview: run.preview }),
      managed: { subagentId: run.subagentId, run, ...(controls && { controls }) },
    },
  });
}

function linkedMessage(link: SubagentLink, message?: SubagentMessage): SubagentMessage {
  const { child, subagentId, title } = link;
  const { identity, record } = activeSideChatSession(link);
  // A saved link can still open the conversation when its parent history is unavailable.
  const id = "linked:" + subagentId;
  const base =
    message ??
    createSubagentMessage({
      timestamp:
        "createdAt" in record ? new Date(record.createdAt).toISOString() : record.startedAt,
      meta: {
        kind: "subagent",
        partId: id,
        correlationKey: id,
        agent: title,
        description: title,
        status: "pending",
      },
    });
  return {
    ...base,
    meta: {
      ...base.meta,
      externalSessionId: identity.externalSessionId,
      sourceSession: {
        ...identity,
        runtimeProfileId: record.runtimeProfileId,
        sessionScope: agentSessionScopeForChat(child),
      },
      managed: { ...base.meta.managed, subagentId, child },
    },
  };
}

// Each run or link update replaces its snapshot. Reuse both the message and its
// revision while the parent streams, so a token never rehashes the full preview.
function card(message: SubagentMessage) {
  return { message, revision: `:${hashText(0, JSON.stringify(message.meta))}` };
}
type ManagedCard = ReturnType<typeof card>;

const runCards = new WeakMap<
  SubagentRun,
  { link: SubagentLink | undefined; scope: RunnerWorkspaceRef; card: ManagedCard }
>();
const linkCards = new WeakMap<SubagentLink, ManagedCard>();

function runCard(
  run: SubagentRun,
  link: SubagentLink | undefined,
  scope: RunnerWorkspaceRef,
): ManagedCard {
  const cached = runCards.get(run);
  if (
    cached &&
    cached.link === link &&
    cached.scope.runnerId === scope.runnerId &&
    cached.scope.workspaceId === scope.workspaceId
  )
    return cached.card;

  const base = managedRunMessage(run, link?.readOnly ? undefined : scope);
  const result = card(link ? linkedMessage(link, base) : base);
  runCards.set(run, { link, scope, card: result });
  return result;
}

function savedCard(link: SubagentLink): ManagedCard {
  const cached = linkCards.get(link);
  if (cached) return cached;
  const result = card(linkedMessage(link));
  linkCards.set(link, result);
  return result;
}

// A saved tool row can carry its completion time even when it started a run.
function startTime({ meta, timestamp }: AgentChatMessage): number {
  if ((meta?.kind === "tool" || meta?.kind === "subagent") && meta.startedAtMs !== undefined)
    return meta.startedAtMs;
  return Date.parse(timestamp);
}

/** Join by run, never title. Prefer the actual tool call position to the launch clock. */
export function projectManagedSubagents(
  messages: SessionMessagesState,
  runs: readonly LiveSubagentRun["run"][],
  links: readonly SubagentLink[],
  scope: RunnerWorkspaceRef,
): SessionMessagesState {
  if (
    !runs.length &&
    !links.length &&
    !messages.items.some(({ meta }) => meta?.kind === "subagent" && meta.managed)
  )
    return messages;
  const cards = new Map<string, ManagedCard>();
  const runsByRequest = new Map<string, string>();
  for (const run of runs) {
    if (run.clientRequestId) runsByRequest.set(run.clientRequestId, runKey(run));
  }
  const anchors = new Map<string, number>();
  const hidden = new Set<number>();
  const linked = new Map(links.map((link) => [link.subagentId, link]));
  const represented = new Set<string>();
  const add = (run: SubagentRun) => {
    represented.add(run.subagentId);
    const entry = runCard(run, linked.get(run.subagentId), scope);
    cards.set(entry.message.meta.correlationKey, entry);
  };
  messages.items.forEach(({ meta }, index) => {
    if (meta?.kind === "subagent" && meta.managed?.run) {
      add(meta.managed.run);
      hidden.add(index);
    }
    if (meta?.kind !== "tool") return;
    const id = launchRunKey(meta, runsByRequest);
    if (!id) return;
    if (!anchors.has(id)) anchors.set(id, index);
    else hidden.add(index);
  });
  for (const run of runs) add(run);
  for (const link of links) {
    if (represented.has(link.subagentId)) continue;
    const entry = savedCard(link);
    cards.set(entry.message.meta.correlationKey, entry);
  }
  if (!cards.size) return messages;
  const anchored = new Map<number, AgentChatMessage>();
  const timed: AgentChatMessage[] = [];
  let version = messages.version;
  for (const [id, { message, revision }] of cards) {
    const index = anchors.get(id);
    if (index !== undefined) anchored.set(index, message);
    else timed.push(message);
    version = hashText(version, revision);
  }
  timed.sort((a, b) => startTime(a) - startTime(b));
  const items: AgentChatMessage[] = [];
  let cursor = 0;
  messages.items.forEach((message, index) => {
    if (hidden.has(index) || isRepresentedDelivery(message, cards)) return;
    while (cursor < timed.length && startTime(timed[cursor]!) < startTime(message)) {
      items.push(timed[cursor++]!);
    }
    items.push(anchored.get(index) ?? message);
  });
  items.push(...timed.slice(cursor));
  return { ...messages, items, version };
}
