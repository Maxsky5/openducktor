import type { AgentImageGenerationPart } from "@openducktor/contracts";
import { codexUsageLimitHistoryNotice } from "./codex-usage-limit";
import {
  AGENT_SESSION_SYSTEM_PROMPT_PREFIX,
  AgentRuntimeQueryError,
  compareRuntimeVersion,
  type AgentSessionHistoryMessage,
  type AgentModelSelection,
  type LoadAgentSessionHistoryInput,
} from "@openducktor/core";
import { applyFinalAssistantTurnMetadata } from "./codex-app-server-history";
import { isCodexThreadNotLoadedError } from "./codex-app-server-shared";
import { codexTurnItemsFromThreadRead, toHistoryMessage } from "./codex-app-server-transcript";
import type { CodexMappingContext } from "./codex-canonical-events";
import type { CodexThreadItemInput, CodexTimedThreadItem } from "./codex-event-mapper";
import { createCodexEventMapperPipeline } from "./codex-event-mapper-pipeline";
import {
  type CodexForkBoundary,
  codexForkBoundaryHistoryMessage,
  codexForkedFromThreadId,
  codexForkHistoryIsChildOwned,
  resolveCodexForkBoundary,
} from "./codex-fork-boundary";
import { projectCodexCanonicalEventsToHistory } from "./codex-history-projector";
import { codexHistoryAllowsUnload } from "./codex-thread-unload";
import {
  type CodexSubagentProfile,
  type CodexSubagentScope,
  readCodexSubagentProfile,
} from "./codex-subagent-profile";
import type {
  CodexImageGenerationItem,
  CodexImageGenerationPreparer,
} from "./codex-image-generation";
import type { CodexThreadInventoryReader } from "./codex-thread-inventory";
import type {
  CodexAppServerClient,
  CodexAppServerAdapterOptions,
  CodexSessionState,
  CodexThreadHistoryReadResponse,
} from "./types";

type CodexSessionHistoryRuntime = {
  client: CodexAppServerClient;
  runtimeId: string;
};

type CodexHistoryOwnership = {
  forkBoundary: CodexForkBoundary | null;
  inheritedThreadIdsByTurnId: ReadonlyMap<string, string>;
};

type CodexSessionHistoryInput = {
  input: LoadAgentSessionHistoryInput;
  thread?: CodexThreadHistoryReadResponse | undefined;
  session: CodexSessionState | undefined;
  runtime: CodexSessionHistoryRuntime;
  prepareImageGenerations?: CodexImageGenerationPreparer | undefined;
  threadInventory: Pick<CodexThreadInventoryReader, "readThreadHistory" | "readThreadTurnIds">;
  directoriesMatch: CodexAppServerAdapterOptions["directoriesMatch"];
  readRunningItems: (turnId: string) => CodexTimedThreadItem[];
  readRunningTurnModel: (threadId: string, turnId: string) => AgentModelSelection | undefined;
};

export const loadCodexSessionHistory = async ({
  input,
  thread,
  session,
  runtime,
  threadInventory,
  directoriesMatch,
  prepareImageGenerations,
  readRunningItems,
  readRunningTurnModel,
}: CodexSessionHistoryInput): Promise<AgentSessionHistoryMessage[]> => {
  if (session?.firstTurnHistory) {
    const promptMessage = systemPromptMessage(input, session);
    const history = session.firstTurnHistory.snapshot();
    return promptMessage ? [promptMessage, ...history] : history;
  }
  const { client, runtimeId } = runtime;
  const response = await threadInventory.readThreadHistory(client, input, thread);
  if (session) session.withoutSubagents ??= codexHistoryAllowsUnload(response);
  // Paginated Codex history can omit unfinished items until they complete.
  const active = response.thread.turns.at(-1);
  if (active?.status === "inProgress") {
    const saved = new Set(active.items.map((item) => item.id));
    for (const item of readRunningItems(active.id)) {
      if (!saved.has(item.id)) active.items.push(item);
    }
  }
  const historyOwnership = await loadHistoryOwnership(client, threadInventory, response);
  let preparedImages: Map<CodexImageGenerationItem, AgentImageGenerationPart> | undefined;
  if (prepareImageGenerations) {
    const images = codexTurnItemsFromThreadRead(response).flatMap(({ item, turn }) =>
      item.type === "imageGeneration"
        ? [
            {
              item,
              context: {
                turnId: turn.id,
                turnStatus: turn.status,
                ref: {
                  runnerId: input.runnerId,
                  workspaceId: input.workspaceId,
                  workingDirectory: input.workingDirectory,
                  externalSessionId: input.externalSessionId,
                  runtimeKind: "codex" as const,
                },
              },
            },
          ]
        : [],
    );
    const parts = images.length > 0 ? await prepareImageGenerations(images) : [];
    if (parts.length !== images.length)
      throw new Error(
        "Image history preparation returned incomplete results. Reload this session.",
      );
    preparedImages = new Map(
      images.map(({ item, context }, index) => {
        const part = parts[index];
        if (!part || part.itemId !== item.id || part.turnId !== context.turnId)
          throw new Error("Image history preparation returned another image. Reload this session.");
        return [item, part];
      }),
    );
  }
  const subagentProfiles = await loadSubagentProfiles(
    client,
    input,
    response,
    historyOwnership.inheritedThreadIdsByTurnId,
    directoriesMatch,
  );
  return toHistory({
    input,
    session,
    response,
    runtimeId,
    historyOwnership,
    preparedImages,
    readRunningTurnModel,
    subagentProfiles,
  });
};

/** Codex adds `thread/items/read` in this version. */
const CODEX_THREAD_ITEMS_READ_MINIMUM_VERSION = "0.163.0";

/**
 * Loads only the message of one tool part, or no message when the thread does not have the part.
 * Without `history`, only the full history can show the part, and it reuses `thread`.
 */
export const loadCodexToolPartHistory = async ({
  input,
  toolPart: { partId, callId },
  runtimeVersion,
  session,
  runtime: { client, runtimeId },
  threadInventory,
  readRunningItems,
  readRunningTurnModel,
}: Pick<
  CodexSessionHistoryInput,
  "input" | "session" | "runtime" | "readRunningItems" | "readRunningTurnModel"
> & {
  toolPart: { partId: string; callId: string };
  runtimeVersion: string | null;
  threadInventory: Pick<CodexThreadInventoryReader, "readThread" | "searchThreadItem">;
}): Promise<{
  history?: AgentSessionHistoryMessage[];
  thread?: CodexThreadHistoryReadResponse;
}> => {
  // The part and call IDs of an item are the item ID. An answered question has no such item.
  if (partId !== callId || session?.firstTurnHistory) return {};
  const version = compareRuntimeVersion(runtimeVersion, CODEX_THREAD_ITEMS_READ_MINIMUM_VERSION);
  if (!version?.supported) return {};
  const thread = await threadInventory.readThread(client, input.externalSessionId, {
    expectedThreadCwd: input.workingDirectory,
  });
  // Codex cannot read single items of a legacy thread. A fork needs the ownership of all its turns.
  if (thread.thread.historyMode !== "paginated" || codexForkedFromThreadId(thread))
    return { thread };
  for await (const response of threadInventory.searchThreadItem(
    client,
    thread,
    partId,
    readRunningItems,
  )) {
    const message = toHistory({
      input,
      session,
      response,
      runtimeId,
      historyOwnership: { forkBoundary: null, inheritedThreadIdsByTurnId: new Map() },
      preparedImages: undefined,
      readRunningTurnModel,
      subagentProfiles: new Map(),
    }).find(({ parts }) => parts.some((part) => part.kind === "tool" && part.partId === partId));
    if (message) return { history: [message] };
  }
  return { history: [] };
};

const loadHistoryOwnership = async (
  client: CodexAppServerClient,
  threadInventory: CodexSessionHistoryInput["threadInventory"],
  response: CodexThreadHistoryReadResponse,
): Promise<CodexHistoryOwnership> => {
  const inheritedThreadIdsByTurnId = new Map<string, string>();
  let forkBoundary: CodexForkBoundary | null = null;
  let current = response;
  while (true) {
    const parentThreadId = codexForkedFromThreadId(current);
    if (!parentThreadId) break;
    const parentTurnIds = await threadInventory
      .readThreadTurnIds(client, parentThreadId)
      .catch((cause: unknown) => {
        if (isCodexThreadNotLoadedError(cause) && codexForkHistoryIsChildOwned(current)) {
          return null;
        }
        throw cause;
      });
    const boundary = parentTurnIds ? resolveCodexForkBoundary(current, parentTurnIds) : null;
    forkBoundary ??= boundary;
    if (!boundary || boundary.beforeTurnIndex === 0) break;
    const inheritedTurns = current.thread.turns.slice(0, boundary.beforeTurnIndex);
    for (const turn of inheritedTurns) {
      inheritedThreadIdsByTurnId.set(turn.id, parentThreadId);
    }
    const parent = await client.threadRead({ threadId: parentThreadId, includeTurns: false });
    if (parent.thread.id !== parentThreadId) {
      throw new AgentRuntimeQueryError(
        "scope_mismatch",
        `Codex fork source '${parentThreadId}' returned another thread. Reload the matching session.`,
      );
    }
    current = { ...parent, thread: { ...parent.thread, turns: inheritedTurns } };
  }
  return { forkBoundary, inheritedThreadIdsByTurnId };
};

const loadSubagentProfiles = async (
  client: CodexAppServerClient,
  input: LoadAgentSessionHistoryInput,
  response: CodexThreadHistoryReadResponse,
  inheritedThreadIdsByTurnId: ReadonlyMap<string, string>,
  directoriesMatch: CodexAppServerAdapterOptions["directoriesMatch"],
): Promise<Map<string, CodexSubagentProfile>> => {
  const parentsByChild = new Map<string, string>();
  for (const { item, turn } of codexTurnItemsFromThreadRead(response)) {
    if (item.type !== "subAgentActivity" || item.kind !== "started") continue;
    const parentThreadId = inheritedThreadIdsByTurnId.get(turn.id) ?? input.externalSessionId;
    parentsByChild.set(item.agentThreadId, parentThreadId);
  }
  const entries = await Promise.all(
    [...parentsByChild].map(async ([childThreadId, parentThreadId]) => {
      const scope: CodexSubagentScope = { parentThreadId };
      // Inherited children keep their source directory when a fork uses another worktree.
      if (parentThreadId === input.externalSessionId) {
        scope.workingDirectory = input.workingDirectory;
      }
      const profile = await readCodexSubagentProfile(
        client,
        childThreadId,
        scope,
        directoriesMatch,
      );
      return [childThreadId, profile] as const;
    }),
  );
  return new Map(entries);
};

const systemPromptMessage = (
  input: LoadAgentSessionHistoryInput,
  session: CodexSessionState | undefined,
): AgentSessionHistoryMessage | null => {
  const prompt =
    session && session.systemPrompt.trim().length > 0
      ? {
          threadId: session.threadId,
          startedAt: session.summary.startedAt,
          systemPrompt: session.systemPrompt,
        }
      : input.systemPromptContext && {
          threadId: input.externalSessionId,
          startedAt: input.systemPromptContext.startedAt,
          systemPrompt: input.systemPromptContext.systemPrompt,
        };
  if (!prompt) return null;
  const text = prompt.systemPrompt.trim();
  if (!text) return null;
  return {
    messageId: `codex-system-prompt:${prompt.threadId}`,
    role: "system",
    timestamp: prompt.startedAt,
    text: `${AGENT_SESSION_SYSTEM_PROMPT_PREFIX}${text}`,
    parts: [],
  };
};

const toHistory = ({
  input,
  session,
  response,
  runtimeId,
  historyOwnership,
  preparedImages,
  readRunningTurnModel,
  subagentProfiles,
}: {
  input: LoadAgentSessionHistoryInput;
  session: CodexSessionState | undefined;
  response: CodexThreadHistoryReadResponse;
  runtimeId: string;
  historyOwnership: CodexHistoryOwnership;
  preparedImages: ReadonlyMap<CodexImageGenerationItem, AgentImageGenerationPart> | undefined;
  readRunningTurnModel: CodexSessionHistoryInput["readRunningTurnModel"];
  subagentProfiles: ReadonlyMap<string, CodexSubagentProfile>;
}): AgentSessionHistoryMessage[] => {
  const { forkBoundary, inheritedThreadIdsByTurnId } = historyOwnership;
  const eventMapperPipeline = createCodexEventMapperPipeline();
  let boundaryAdded = false;
  // A usage-limit notice follows its turn. A resumed turn can fail before it has any item.
  const turns = response.thread.turns;
  let nextNoticeTurn = 0;
  const usageLimitNoticesBefore = (turnIndex: number): AgentSessionHistoryMessage[] => {
    const notices: AgentSessionHistoryMessage[] = [];
    for (; nextNoticeTurn < turnIndex; nextNoticeTurn += 1) {
      const notice = codexUsageLimitHistoryNotice(turns[nextNoticeTurn]!);
      if (notice) notices.push(notice);
    }
    return notices;
  };
  const projectedHistory = codexTurnItemsFromThreadRead(response).flatMap(
    (
      { item, turnIndex, turn, timestamp, timestampIsApproximate, isFinalAgentMessage, turnTiming },
      index,
    ) => {
      const itemOwnerThreadId = inheritedThreadIdsByTurnId.get(turn.id) ?? input.externalSessionId;
      const model = readRunningTurnModel(itemOwnerThreadId, turn.id);
      const threadItemInput: CodexThreadItemInput = {
        item,
        turn,
        index,
      };
      if (item.type === "imageGeneration" && preparedImages) {
        const prepared = preparedImages.get(item);
        if (!prepared)
          throw new Error("Image history preparation returned no result. Reload this session.");
        threadItemInput.preparedImageGeneration = prepared;
      }
      if (timestamp) {
        threadItemInput.timestamp = timestamp;
      }
      if (isFinalAgentMessage) {
        threadItemInput.isFinalAgentMessage = true;
      }
      const mappingContext: CodexMappingContext = {
        source: "thread_read",
        runtimeId,
        threadId: itemOwnerThreadId,
        turnId: turn.id,
      };
      if (timestamp) {
        mappingContext.timestamp = timestamp;
      }
      if (item.type === "subAgentActivity") {
        const profile = subagentProfiles.get(item.agentThreadId);
        if (profile) mappingContext.subagentProfile = profile;
      }
      const canonicalEvents = eventMapperPipeline.runThreadItem(threadItemInput, mappingContext);
      let history: AgentSessionHistoryMessage[];
      if (canonicalEvents.length > 0) {
        history = projectCodexCanonicalEventsToHistory(canonicalEvents, model);
        if (isFinalAgentMessage) {
          history = history.map((message) =>
            applyFinalAssistantTurnMetadata(message, turnTiming, null),
          );
        }
      } else {
        const message = toHistoryMessage(
          item,
          model,
          timestamp ?? undefined,
          isFinalAgentMessage,
          turnTiming,
          null,
        );
        history = message ? [message] : [];
      }
      if (timestampIsApproximate) {
        history = history.map((message) => ({ ...message, timestampIsApproximate: true }));
      }
      const notices = usageLimitNoticesBefore(turnIndex);
      if (forkBoundary && !boundaryAdded && turnIndex >= forkBoundary.beforeTurnIndex) {
        boundaryAdded = true;
        return [...notices, codexForkBoundaryHistoryMessage(forkBoundary), ...history];
      }
      return [...notices, ...history];
    },
  );
  projectedHistory.push(...usageLimitNoticesBefore(turns.length));
  if (forkBoundary && !boundaryAdded) {
    projectedHistory.push(codexForkBoundaryHistoryMessage(forkBoundary));
  }
  const promptMessage = systemPromptMessage(input, session);
  return promptMessage ? [promptMessage, ...projectedHistory] : projectedHistory;
};
