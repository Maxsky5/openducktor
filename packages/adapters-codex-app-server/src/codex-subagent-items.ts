import type {
  CodexAppServerCollabAgentState,
  CodexAppServerCollabAgentTool,
  CodexAppServerCollabAgentToolCallStatus,
} from "@openducktor/contracts";
import { type AgentStreamPart, subagentResponsePreview } from "@openducktor/core";
import type { CodexMappingContext } from "./codex-canonical-events";
import type { CodexTimedThreadItem } from "./codex-event-mapper";
import {
  type CodexSubagentLinkInput,
  type CodexSubagentLinkState,
  type CodexSubagentNames,
  codexSubagentTaskName,
} from "./codex-subagent-link-state";
import { codexToolTimingFields } from "./codex-tool-timing";

type CodexCollabItem = Extract<CodexTimedThreadItem, { type: "collabAgentToolCall" }>;
type CodexSubagentActivityItem = Extract<CodexTimedThreadItem, { type: "subAgentActivity" }>;
type CodexSubagentItem = CodexCollabItem | CodexSubagentActivityItem;

type StatusMapping = Pick<CodexSubagentLinkInput, "status" | "error" | "responsePreview">;

type CodexSubagentItemErrorContext = {
  aggregateStatus?: CodexAppServerCollabAgentToolCallStatus;
  childThreadId?: string;
  parentThreadId?: string;
  tool?: CodexAppServerCollabAgentTool;
};

class CodexSubagentItemError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CodexSubagentItemError";
  }
}

const itemError = (
  item: CodexSubagentItem,
  message: string,
  context: CodexSubagentItemErrorContext = {},
): CodexSubagentItemError =>
  new CodexSubagentItemError(
    `Malformed Codex subagent item '${item.id}' of type '${item.type}': ${message}. Context: ${JSON.stringify(
      context,
    )}`,
  );

const assertNever = (value: never): never => value;

const mapAgentStatus = (
  state: CodexAppServerCollabAgentState,
  childThreadId: string,
): StatusMapping => {
  switch (state.status) {
    case "pendingInit":
      return { status: "pending" };
    case "running":
      return { status: "running" };
    case "completed": {
      const responsePreview = subagentResponsePreview(state.message);
      return responsePreview ? { status: "completed", responsePreview } : { status: "completed" };
    }
    case "interrupted":
      return { status: "running" };
    case "shutdown":
      return { status: "cancelled" };
    case "errored":
    case "notFound":
      return {
        status: "error",
        error:
          state.message?.trim() || `Codex subagent '${childThreadId}' status is ${state.status}.`,
      };
    default:
      return assertNever(state.status);
  }
};

const mapAggregateStatus = (
  status: CodexAppServerCollabAgentToolCallStatus,
  tool: CodexAppServerCollabAgentTool,
): StatusMapping => {
  if (status === "inProgress") {
    return { status: "running" };
  }
  if (status === "interrupted") return { status: "cancelled" };
  if (status === "failed") {
    return { status: "error", error: `Codex ${tool} subagent call failed.` };
  }
  return { status: tool === "closeAgent" ? "cancelled" : "completed" };
};

const statusForChild = (item: CodexCollabItem, childThreadId: string): StatusMapping => {
  const state = item.agentsStates[childThreadId];
  if (state) {
    return mapAgentStatus(state, childThreadId);
  }
  if (item.tool === "closeAgent" && item.status === "completed") {
    return { status: "cancelled" };
  }
  if (item.status === "failed" || item.status === "interrupted") {
    return mapAggregateStatus(item.status, item.tool);
  }
  if (item.tool === "wait" && item.status !== "inProgress") {
    throw itemError(item, "missing collab agent state", {
      aggregateStatus: item.status,
      childThreadId,
      tool: item.tool,
    });
  }
  return { status: "running" };
};

const collabMetadata = (item: CodexCollabItem, parentThreadId: string, childThreadId?: string) => {
  const codexSubagent: NonNullable<
    NonNullable<CodexSubagentLinkInput["metadata"]>["codexSubagent"]
  > = {
    source: item.type,
    itemId: item.id,
    tool: item.tool,
    parentThreadId,
  };

  if (childThreadId) {
    codexSubagent.childThreadId = childThreadId;
  }

  return {
    codexSubagent,
  };
};

const activityMetadata = (item: CodexSubagentActivityItem, parentThreadId: string) => ({
  codexSubagent: {
    source: item.type,
    itemId: item.id,
    kind: item.kind,
    parentThreadId,
    childThreadId: item.agentThreadId,
    agentPath: item.agentPath,
  },
});

const activityNames = (
  item: CodexSubagentActivityItem,
  ctx: CodexMappingContext,
): CodexSubagentNames => {
  const names: CodexSubagentNames = {};
  const taskName = codexSubagentTaskName(item.agentPath);
  const profile = ctx.subagentProfile;
  if (taskName) names.taskName = taskName;
  if (profile?.name) names.threadName = profile.name;
  if (profile?.agentNickname) names.agentNickname = profile.agentNickname;
  if (profile?.agentRole) names.agentRole = profile.agentRole;
  return names;
};

const collabAgentParts = (
  item: CodexCollabItem,
  ctx: CodexMappingContext,
  linkState: CodexSubagentLinkState,
): AgentStreamPart[] => {
  const spawnPrompt = item.tool === "spawnAgent" ? item.prompt : null;
  if (item.receiverThreadIds.length === 0) {
    if (item.tool !== "spawnAgent") return [];
    const link: CodexSubagentLinkInput = {
      parentThreadId: item.senderThreadId,
      itemId: item.id,
      ...mapAggregateStatus(item.status, item.tool),
      metadata: collabMetadata(item, item.senderThreadId),
    };
    if (ctx.runtimeId) {
      link.runtimeId = ctx.runtimeId;
    }
    if (item.prompt) {
      link.prompt = item.prompt;
    }
    if (spawnPrompt) {
      link.names = { spawnPrompt };
    }
    return [linkState.upsertLink(link)];
  }

  return [...new Set(item.receiverThreadIds)].map((childThreadId) => {
    const mapped = statusForChild(item, childThreadId);
    const link: CodexSubagentLinkInput = {
      parentThreadId: item.senderThreadId,
      childThreadId,
      itemId: item.id,
      ...mapped,
      metadata: collabMetadata(item, item.senderThreadId, childThreadId),
      preferItemCorrelationKey: item.tool === "spawnAgent",
      allowStatusRestart: item.tool === "resumeAgent" && mapped.status === "running",
      ...codexToolTimingFields(item, { running: mapped.status === "running" }),
    };
    if (ctx.runtimeId) {
      link.runtimeId = ctx.runtimeId;
    }
    if (item.prompt) {
      link.prompt = item.prompt;
    }
    if (spawnPrompt) {
      link.names = { spawnPrompt };
    }
    return linkState.upsertLink(link);
  });
};

const subagentActivityParts = (
  item: CodexSubagentActivityItem,
  ctx: CodexMappingContext,
  linkState: CodexSubagentLinkState,
): AgentStreamPart[] => {
  const sourceThreadId = ctx.threadId;
  if (sourceThreadId === item.agentThreadId) {
    throw itemError(item, "subAgentActivity parent thread matches child thread", {
      parentThreadId: sourceThreadId,
      childThreadId: item.agentThreadId,
    });
  }
  const route = linkState.routeForChild(item.agentThreadId, ctx.runtimeId);
  if (item.kind !== "started" && route?.parentExternalSessionId !== sourceThreadId) {
    return [];
  }
  const runtimeId = route?.runtimeId ?? ctx.runtimeId;
  const link: CodexSubagentLinkInput = {
    parentThreadId: sourceThreadId,
    childThreadId: item.agentThreadId,
    itemId: item.id,
    status: item.kind === "completed" ? "completed" : "running",
    names: activityNames(item, ctx),
    metadata: activityMetadata(item, sourceThreadId),
  };
  // Codex records one time for an activity. The started activity gives the start of its subagent.
  const activityAtMs = item.completedAtMs ?? item.startedAtMs;
  if (item.kind === "started" && activityAtMs !== undefined && activityAtMs !== null) {
    link.startedAtMs = activityAtMs;
  }
  if (
    item.kind === "completed" &&
    item.completedAtMs !== undefined &&
    item.completedAtMs !== null
  ) {
    link.endedAtMs = item.completedAtMs;
  }
  if (runtimeId) {
    link.runtimeId = runtimeId;
  }
  return [linkState.upsertLink(link)];
};

export const codexSubagentPartsFromItem = (
  item: CodexSubagentItem,
  ctx: CodexMappingContext,
  linkState: CodexSubagentLinkState,
): AgentStreamPart[] =>
  item.type === "collabAgentToolCall"
    ? collabAgentParts(item, ctx, linkState)
    : subagentActivityParts(item, ctx, linkState);
