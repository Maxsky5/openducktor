import type {
  ModelRef,
  OpenCodeClient,
  SessionInboxInfo,
  SessionInboxUser,
  SessionInfo,
  SessionMessageInfo,
  SessionMessageAssistant,
  SessionMessageSynthetic,
  SessionMessageUser,
} from "@opencode/client";
import {
  isOpenCodeContinuationInput,
  isOpenCodeContinuationMessage,
  isOpenCodeUserTurn,
} from "./opencode-interrupted-turn";
import {
  GOAL_SLASH_COMMAND,
  agentSessionHistoryMessageSchema,
  agentStreamPartSchema,
  agentToolDataSchema,
  fileDiffSchema,
  type AgentSessionHistoryMessage,
  type AgentTranscriptStreamPart,
  type AgentTranscriptUserMessageDisplayPart,
  type AgentTranscriptModelSelection,
  type AgentNativeFileReference,
  type AgentToolDenial,
  type AgentToolResultContent,
  type AgentUserMessageOrigin,
} from "@openducktor/contracts";
import {
  completedOpenCodeReplies,
  isStoppedOpenCodeReply,
  openCodeTurnGenerationRates,
} from "./opencode-turn-generation-rate";
import { readOpenCodeGoalKickoffObjective } from "./opencode-goals";
import { jobContext, updateJobTool, type JobContext } from "./opencode-job-projection";
import { resultEndedAt } from "./opencode-kept-result";
import {
  type AcceptedAgentUserMessage,
  type AgentEvent,
  detectAgentFileReferenceKind,
  subagentResponsePreview,
} from "@openducktor/core";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { resolveOpencodeToolStrategy } from "./tool-strategy-catalog";
import { deriveToolPreview } from "./tool-preview";
import type { OpencodeSessionContextUsage } from "./opencode-session-runtime-signals";
import {
  isFailedShellExit,
  shellExitError,
  updateShellTool,
  isShellNotice,
  projectShellPart,
  shellContext,
  type ShellContext,
} from "./opencode-shell-projection";

type SessionHistoryCompactionNotice = Extract<
  NonNullable<Extract<AgentSessionHistoryMessage, { role: "system" }>["notice"]>,
  { reason: "session_compacted" }
>;

export const modelSelection = (model: ModelRef): AgentTranscriptModelSelection => {
  const selection: AgentTranscriptModelSelection = {
    providerId: model.providerID,
    modelId: model.id,
  };
  if (model.variant) selection.variant = model.variant;
  return selection;
};

export function selectedModel(detail: SessionInfo) {
  if (!detail.model) return;
  const selection = modelSelection(detail.model);
  if (detail.agent) selection.profileId = detail.agent;
  return selection;
}

export const iso = (epoch: number): string => new Date(epoch).toISOString();

type AssistantTokens = NonNullable<Extract<SessionMessageInfo, { type: "assistant" }>["tokens"]>;
const tokenTotal = (tokens: AssistantTokens): number =>
  tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write;

/** Match the native TUI: use the last measured assistant after compaction and before a staged revert. */
export const projectContextUsage = (
  messages: readonly SessionMessageInfo[],
  boundary?: string,
): OpencodeSessionContextUsage | null => {
  const boundaryIndex = boundary ? messages.findIndex((message) => message.id === boundary) : -1;
  if (boundary && boundaryIndex === -1) return null;
  const end = boundaryIndex === -1 ? messages.length : boundaryIndex;
  const compactionIndex = messages.findLastIndex(
    (message, index) =>
      message.type === "compaction" && message.status === "completed" && index < end,
  );
  const last = messages.findLast(
    (message, index) =>
      message.type === "assistant" &&
      message.tokens !== undefined &&
      index > compactionIndex &&
      index < end,
  );
  if (last?.type !== "assistant" || !last.tokens) return null;
  const totalTokens = tokenTotal(last.tokens);
  return totalTokens > 0 ? { totalTokens, model: modelSelection(last.model) } : null;
};

const shellExitSchema = z.number().int();

const nativeSkillAttachmentsSchema = z.array(
  z.object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1),
    text: z.string().optional(),
    mention: z
      .object({
        text: z.string(),
        start: z.number().finite(),
        end: z.number().finite(),
      })
      .optional(),
  }),
);

const nativeToolFileDiffsSchema = z.array(
  fileDiffSchema.pick({ file: true, additions: true, deletions: true }).extend({
    patch: z.string(),
    status: z.enum(["added", "deleted", "modified"]),
  }),
);

const nativeWriteInputSchema = z.object({ path: z.string(), content: z.string() });
const instructionPathsSchema = z.object({ paths: z.array(z.string()) });

type UserAttachmentKind = Extract<
  AgentTranscriptUserMessageDisplayPart,
  { kind: "attachment" }
>["attachment"]["kind"];

const attachmentKindFromMime = (mime: string): UserAttachmentKind | null => {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  if (mime === "application/pdf") return "pdf";
  return null;
};

const userDisplay = (
  message: Pick<
    Extract<SessionMessageInfo, { type: "user" }>,
    "text" | "files" | "agents" | "skills"
  >,
  messageId: string,
): AgentTranscriptUserMessageDisplayPart[] => [
  { kind: "text", text: message.text },
  ...(message.files ?? []).map((file, index): AgentTranscriptUserMessageDisplayPart => {
    const snapshotUri = `data:${file.mime};base64,${z.string().parse(file.data)}`;
    const uri = file.source.type === "uri" ? file.source.uri : snapshotUri;
    const path = uri.startsWith("file:") ? fileURLToPath(uri) : uri;
    const attachmentKind = attachmentKindFromMime(file.mime);
    if (!file.mention && attachmentKind)
      return {
        kind: "attachment",
        attachment: {
          id: `${messageId}:attachment:${index}`,
          path: snapshotUri,
          name: file.name ?? `OpenCode ${attachmentKind} attachment`,
          kind: attachmentKind,
          mime: file.mime,
        },
      };
    const part: Extract<AgentTranscriptUserMessageDisplayPart, { kind: "file_reference" }> = {
      kind: "file_reference",
      file: {
        id: path,
        path,
        name: file.name ?? (file.source.type === "uri" ? basename(path) : "OpenCode file"),
        kind: detectAgentFileReferenceKind({
          filePath: path,
          mime: file.mime,
          isDirectory: file.mime === "application/x-directory",
        }),
      },
    };
    if (file.mention)
      part.sourceText = {
        value: file.mention.text,
        start: file.mention.start,
        end: file.mention.end,
      };
    return part;
  }),
  ...(message.agents ?? []).map((agent): AgentTranscriptUserMessageDisplayPart => {
    const part: Extract<AgentTranscriptUserMessageDisplayPart, { kind: "subagent_reference" }> = {
      kind: "subagent_reference",
      subagent: { id: agent.name, name: agent.name },
    };
    if (agent.mention)
      part.sourceText = {
        value: agent.mention.text,
        start: agent.mention.start,
        end: agent.mention.end,
      };
    return part;
  }),
  ...(message.skills === undefined ? [] : nativeSkillAttachmentsSchema.parse(message.skills)).map(
    (skill): AgentTranscriptUserMessageDisplayPart => {
      const part: Extract<AgentTranscriptUserMessageDisplayPart, { kind: "skill_mention" }> = {
        kind: "skill_mention",
        // Native attachments contain a skill ID, not a filesystem path.
        skill: { id: skill.id, name: skill.name, path: skill.id },
      };
      if (skill.mention)
        part.sourceText = {
          value: skill.mention.text,
          start: skill.mention.start,
          end: skill.mention.end,
        };
      return part;
    },
  ),
];

// Mirrors the prompt metadata of `packages/core/src/automation.ts` of OpenCode 2.4.1.
// OpenCode accepts any name with one character, so a blank name gives no origin.
const automationMetadataSchema = z.object({
  automation: z.object({ name: z.string().trim().min(1) }),
});

/** Who sent a prompt that the user did not type: an OpenCode automation. */
const userOrigin = (
  input: Pick<SessionMessageUser, "metadata">,
): AgentUserMessageOrigin | undefined => {
  const name = automationMetadataSchema.safeParse(input.metadata).data?.automation.name;
  return name === undefined ? undefined : { kind: "automation", name };
};

export const projectInboxUser = (
  item: Pick<SessionInboxUser, "id" | "sessionID" | "time" | "payload">,
  state: "queued" | "read" = "queued",
): AcceptedAgentUserMessage => {
  const accepted: AcceptedAgentUserMessage = {
    type: "user_message",
    externalSessionId: item.sessionID,
    messageId: item.id,
    timestamp: iso(item.time.created),
    message: item.payload.text,
    parts: userDisplay(item.payload, item.id),
    state,
  };
  const origin = userOrigin(item.payload);
  if (origin) accepted.origin = origin;
  return accepted;
};

/** The user message of an inbox item. A continuation has none. */
export const projectVisibleInboxUser = (
  item: SessionInboxInfo,
  state: "queued" | "read" = "queued",
): AcceptedAgentUserMessage[] =>
  item.type === "user" && !isOpenCodeContinuationInput(item.payload)
    ? [projectInboxUser(item, state)]
    : [];

type SubagentCompletion = {
  state: "completed" | "error" | "cancelled";
  created: number;
  body: string | undefined;
};

const subagentResultBody = (
  message: SessionMessageSynthetic,
  childID: string,
  state: SubagentCompletion["state"],
): string | undefined => {
  if (message.description === undefined) return undefined;
  const prefix = `<background-result kind="subagent" sessionID="${childID}" state="${state}" description="${message.description}">\n`;
  const suffix = "\n</background-result>";
  if (!message.text.startsWith(prefix) || !message.text.endsWith(suffix)) return undefined;
  return message.text.slice(prefix.length, -suffix.length).trim();
};

const subagentCompletions = (
  messages: Iterable<SessionMessageInfo>,
): Map<string, SubagentCompletion> => {
  const completions = new Map<string, SubagentCompletion>();
  const openCalls = new Map<string, string[]>();
  for (const message of messages) {
    if (message.type === "assistant") {
      for (const part of message.content) {
        if (
          part.type !== "tool" ||
          part.name !== "subagent" ||
          part.state.status !== "completed" ||
          !("metadata" in part.state) ||
          part.state.metadata?.status !== "running"
        )
          continue;
        const childID = z.string().safeParse(part.state.metadata.sessionID).data;
        if (childID !== undefined)
          openCalls.set(childID, [...(openCalls.get(childID) ?? []), part.id]);
      }
    }
    if (message.type !== "synthetic" || message.metadata?.source !== "subagent") continue;
    const childID = z.string().safeParse(message.metadata.childID).data;
    const { state } = message.metadata;
    if (
      childID === undefined ||
      (state !== "completed" && state !== "error" && state !== "cancelled")
    )
      continue;
    // A child that goes idle with background work left reports `state="running"` in the text
    // only, and reports again when that work ends (`SubagentCompletion.deliver` of OpenCode 2.4.1).
    if (
      message.text.startsWith(
        `<background-result kind="subagent" sessionID="${childID}" state="running"`,
      )
    )
      continue;
    const body = subagentResultBody(message, childID, state);
    for (const callID of openCalls.get(childID) ?? [])
      completions.set(callID, { state, created: resultEndedAt(message), body });
    openCalls.delete(childID);
  }
  return completions;
};

const nativeTurnDurations = (messages: Iterable<SessionMessageInfo>): Map<string, number> => {
  const durations = new Map<string, number>();
  let startedAt: number | undefined;
  for (const message of messages) {
    if (message.type === "idle") startedAt = undefined;
    if (message.type !== "assistant") continue;
    startedAt ??= message.time.created;
    if (isStoppedOpenCodeReply(message)) {
      durations.set(message.id, Math.max(0, message.time.completed - startedAt));
      startedAt = undefined;
    }
  }
  return durations;
};

export type OpenCodeMessageProjectionContext = {
  readonly completions: ReadonlyMap<string, SubagentCompletion>;
  readonly durations: ReadonlyMap<string, number>;
  readonly completedReplies: ReadonlySet<string>;
  readonly generationRates: ReadonlyMap<string, number>;
  readonly shells: ShellContext;
  readonly jobs: JobContext;
  /** The idle records of failed turns whose reply already shows the error. */
  readonly shownFailures: ReadonlySet<string>;
  /** The automatic denials of the calls that failed while the projector observed them live. */
  readonly denials?: ReadonlyMap<string, AgentToolDenial>;
  /** Scrubs profile secret values from native error notices only. */
  readonly redactError?: ((text: string) => string) | undefined;
};

/** The idle records of failed turns whose reply already shows the error. */
const shownFailures = (messages: Iterable<SessionMessageInfo>): Set<string> => {
  const shown = new Set<string>();
  let replyFailed = false;
  for (const message of messages) {
    if (message.type === "assistant" && message.error) replyFailed = true;
    if (message.type !== "idle") continue;
    if (message.outcome === "failed" && replyFailed) shown.add(message.id);
    replyFailed = false;
  }
  return shown;
};

// Mirrors `packages/core/src/plugin/fork-notice.ts` of OpenCode 2.4.1. The transcript shows its own
// fork notice, and this one only tells the model that it works in a fork.
const isForkNotice = (message: SessionMessageInfo): boolean =>
  message.type === "synthetic" && message.id.startsWith("msg_fork_notice_");

/**
 * A synthetic message that only the model reads, as the OpenCode timeline decides
 * (`isNotice` of `packages/session-ui/src/timeline/projection.ts`): it has no description and
 * reports no error.
 */
const isModelOnlySynthetic = (message: SessionMessageInfo): boolean =>
  message.type === "synthetic" &&
  !message.description?.trim() &&
  message.metadata?.state !== "error";

/**
 * The instructions that OpenCode gives the model: a change of its instruction entries
 * (`session.instructions.updated`), or the instruction files that it loads for a path
 * (`packages/core/src/session/instructions.ts`). The transcript shows the OpenDucktor system prompt
 * of the session in their place.
 */
const isInstructionNotice = (message: SessionMessageInfo): boolean =>
  (message.type === "system" && message.metadata?.notice === "instructions") ||
  (message.type === "synthetic" &&
    instructionPathsSchema.safeParse(message.metadata?.instruction).success);

/** A notice that waits in the inbox, in the shape of the message that its delivery records. */
export const waitingNotice = (
  item: Extract<SessionInboxInfo, { type: "synthetic" }>,
): SessionMessageSynthetic => ({
  id: item.id,
  type: "synthetic",
  time: { created: item.time.created },
  ...item.payload,
});

const waitingNotices = (inbox: Iterable<SessionInboxInfo>): SessionMessageSynthetic[] =>
  [...inbox].flatMap((item) => (item.type === "synthetic" ? [waitingNotice(item)] : []));

/**
 * The context of a projection. A call card shows the result of its task from the notice of
 * OpenCode, also while the notice waits in the inbox for delivery. Stop session leaves the notice
 * of a stopped task waiting, so the next input of the session delivers it.
 */
export const messageProjectionContext = (
  messages: Iterable<SessionMessageInfo>,
  inbox: Iterable<SessionInboxInfo> = [],
  rates?: ReadonlyMap<string, number>,
): OpenCodeMessageProjectionContext => {
  const retained = [...messages];
  const results = [...retained, ...waitingNotices(inbox)];
  return {
    completions: subagentCompletions(results),
    durations: nativeTurnDurations(retained),
    completedReplies: completedOpenCodeReplies(retained),
    generationRates: rates ?? openCodeTurnGenerationRates(retained, {}),
    shells: shellContext(results),
    jobs: jobContext(results),
    shownFailures: shownFailures(retained),
  };
};

/**
 * The arguments in the ended input text of a tool. OpenCode ends the input with the raw model
 * text: the claude-agent provider sends none, and OpenCode fails a tool with malformed text and
 * reports it. `session.tool.called` then brings the parsed arguments.
 */
const settledToolInput = (text: string) => {
  if (!text) return undefined;
  try {
    return agentToolDataSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
};

/**
 * OpenCode records that the transcript shows elsewhere or that only the model reads. A switch of
 * agent, model, or location shows on each reply and in the session header. Shell, job, and subagent
 * results show on the card of their call. Instructions only set the context of the model.
 */
const isVisibleNativeMessage = (
  message: SessionMessageInfo,
  context?: Pick<OpenCodeMessageProjectionContext, "shells" | "jobs" | "shownFailures">,
): boolean =>
  message.type !== "agent-switched" &&
  message.type !== "model-switched" &&
  message.type !== "location-switched" &&
  !(message.type === "idle" && message.outcome === "succeeded") &&
  !context?.shownFailures.has(message.id) &&
  !(message.type === "synthetic" && message.metadata?.source === "subagent") &&
  !isForkNotice(message) &&
  !isModelOnlySynthetic(message) &&
  !isInstructionNotice(message) &&
  !isOpenCodeContinuationMessage(message) &&
  !context?.shells.hidden.has(message.id) &&
  !context?.jobs.hidden.has(message.id);

export const projectMessages = (
  messages: SessionMessageInfo[],
  context = messageProjectionContext(messages),
  settledToolInputs?: ReadonlySet<string>,
): AgentSessionHistoryMessage[] => {
  let latestUserId: string | undefined;
  let runningModel: AgentTranscriptModelSelection | undefined;
  // Steered input joins the current execution. A native idle record ends that evidence.
  for (const message of messages.toReversed()) {
    if (message.type === "idle") break;
    if (isOpenCodeUserTurn(message) && !latestUserId) latestUserId = message.id;
    if (message.type === "assistant" && !runningModel)
      runningModel = { ...modelSelection(message.model), profileId: message.agent };
  }
  return messages
    .filter((message) => isVisibleNativeMessage(message, context))
    .map((message) => {
      const projected = projectMessage(message, context, settledToolInputs);
      return projected.role === "user" && projected.messageId === latestUserId && runningModel
        ? { ...projected, model: runningModel }
        : projected;
    });
};

const projectAssistantContent = (
  message: SessionMessageAssistant,
  content: SessionMessageAssistant["content"][number],
  ordinal: number,
  context?: OpenCodeMessageProjectionContext,
  settledToolInputs?: ReadonlySet<string>,
): AgentTranscriptStreamPart[] => {
  const part = { messageId: message.id };
  if (content.type === "text")
    return [
      {
        ...part,
        kind: "text",
        partId: `${message.id}:text:${ordinal}`,
        text: content.text,
        completed: message.time.completed !== undefined,
      },
    ];
  if (content.type === "reasoning")
    return [
      {
        ...part,
        kind: "reasoning",
        partId: `${message.id}:reasoning:${ordinal}`,
        text: content.text,
        completed: content.time?.completed !== undefined || message.time.completed !== undefined,
      },
    ];
  const state = content.state;
  const metadata = "metadata" in state ? state.metadata : undefined;
  const resultContent =
    state.status === "completed" || state.status === "error"
      ? state.content?.map((result): AgentToolResultContent => {
          if (result.type === "text") return { kind: "text", text: result.text };
          const file: AgentNativeFileReference = { uri: result.uri, mime: result.mime };
          if (result.name) file.name = result.name;
          return { kind: "file", file };
        })
      : undefined;
  const tool: Extract<AgentTranscriptStreamPart, { kind: "tool" }> = {
    ...part,
    kind: "tool",
    partId: content.id,
    callId: content.id,
    tool: content.name,
    toolType: resolveOpencodeToolStrategy(content.name).toolType,
    status: state.status === "streaming" ? "pending" : state.status,
  };
  if (state.status === "streaming") {
    const settled = settledToolInputs ? settledToolInputs.has(content.id) : state.input.length > 0;
    tool.inputStreaming = !settled;
    if (settled) {
      const input = settledToolInput(state.input);
      if (input) tool.input = input;
    }
  }
  if (content.time.ran !== undefined) tool.startedAtMs = content.time.ran;
  if (state.status !== "streaming") tool.input = state.input;
  const previewInput = state.status === "streaming" ? tool.input : state.input;
  const preview = previewInput
    ? deriveToolPreview({ tool: content.name, rawInput: previewInput, metadata })
    : undefined;
  if (preview) tool.preview = preview;
  if (resultContent) {
    tool.resultContent = resultContent;
    tool.output = resultContent
      .filter((item) => item.kind === "text")
      .map((item) => item.text)
      .join("\n");
  }
  if (state.status === "error") {
    tool.error = state.error.message;
    const denial = context?.denials?.get(content.id);
    if (denial) tool.denial = denial;
  }
  if (metadata) tool.metadata = metadata;
  // OpenCode completes a shell call that exits with an error code. Codex and Claude report it as
  // failed, so it fails here too.
  if (tool.toolType === "bash" && state.status === "completed") {
    const exit = shellExitSchema.safeParse(metadata?.exit).data;
    if (isFailedShellExit(exit)) {
      tool.status = "error";
      tool.error = shellExitError(exit);
    }
  }
  if (
    tool.toolType === "file_edit" &&
    state.status === "completed" &&
    state.metadata?.files !== undefined
  ) {
    const files = nativeToolFileDiffsSchema.safeParse(state.metadata.files);
    if (!files.success)
      throw new Error(
        `OpenCode returned invalid file diffs for tool '${content.id}'. Check the applied changes in OpenCode, then reload the conversation.`,
      );
    tool.fileDiffs = files.data.map(({ file, patch, status, additions, deletions }) => ({
      file,
      diff: patch,
      type: status,
      additions,
      deletions,
    }));
  }
  if (content.name === "write" && state.status === "completed") {
    const input = nativeWriteInputSchema.safeParse(state.input);
    if (input.success)
      tool.fileContent = [{ file: input.data.path, content: input.data.content, type: "modified" }];
  }
  if (content.time.completed !== undefined) tool.endedAtMs = content.time.completed;
  updateShellTool(content, tool, context?.shells);
  updateJobTool(content, tool, context?.jobs);
  if (content.name !== "subagent") return [tool];
  const input = z.record(z.string(), z.json()).safeParse(tool.input).data;
  // Native progress confirms ownership; tool input can name an unrelated session.
  const childID = z.string().safeParse(metadata?.sessionID).data;
  const completion = context?.completions.get(content.id);
  // A completed tool can leave its child running in the background.
  const backgrounded = tool.status === "completed" && metadata?.status === "running";
  let status = completion?.state ?? (backgrounded ? "running" : tool.status);
  if (state.status === "error") status = state.error.type === "aborted" ? "cancelled" : "error";
  const subagent: Extract<AgentTranscriptStreamPart, { kind: "subagent" }> = {
    ...part,
    kind: "subagent",
    partId: `${content.id}:subagent`,
    correlationKey: `call:${content.id}`,
    status,
    executionMode: input?.background === true || backgrounded ? "background" : "foreground",
    startedAtMs: tool.startedAtMs,
  };
  if (childID) subagent.externalSessionId = childID;
  const agent = z.string().safeParse(input?.agent).data;
  const prompt = z.string().safeParse(input?.prompt).data;
  const description = z.string().safeParse(input?.description).data;
  if (agent !== undefined) subagent.agent = agent;
  if (prompt !== undefined) subagent.prompt = prompt;
  if (description !== undefined) subagent.description = description;
  if (metadata) subagent.metadata = metadata;
  if (status === "completed") {
    const response = subagentResponsePreview(completion ? completion.body : tool.output);
    if (response && response !== "Subagent completed without a text response.")
      subagent.responsePreview = response;
  }
  const error = completion?.state === "error" ? completion.body : tool.error;
  if (error) subagent.error = context?.redactError?.(error) ?? error;
  else if (completion?.state === "cancelled") subagent.error = "Subagent cancelled.";
  if (completion) subagent.endedAtMs = completion.created;
  else if (status !== "running" && tool.endedAtMs !== undefined)
    subagent.endedAtMs = tool.endedAtMs;
  return [subagent];
};

/** History and live events use the same native content order and part IDs. */
export const projectMessage = (
  message: SessionMessageInfo,
  context?: OpenCodeMessageProjectionContext,
  settledToolInputs?: ReadonlySet<string>,
): AgentSessionHistoryMessage => {
  const base = { messageId: message.id, timestamp: iso(message.time.created) };
  const goalObjective = readOpenCodeGoalKickoffObjective(message);
  if (goalObjective !== null) {
    const text = `/${GOAL_SLASH_COMMAND.trigger} ${goalObjective}`;
    return agentSessionHistoryMessageSchema.parse({
      ...base,
      role: "user",
      text,
      displayParts: [{ kind: "text", text }],
      state: "read",
      parts: [],
    });
  }
  if (message.type === "user") {
    const user: Extract<AgentSessionHistoryMessage, { role: "user" }> = {
      ...base,
      role: "user",
      text: message.text,
      displayParts: userDisplay(message, message.id),
      state: "read",
      parts: [],
    };
    const origin = userOrigin(message);
    if (origin) user.origin = origin;
    return agentSessionHistoryMessageSchema.parse(user);
  }
  if (message.type === "assistant") {
    let textOrdinal = 0;
    let reasoningOrdinal = 0;
    const parts: AgentTranscriptStreamPart[] = message.content.flatMap((content) => {
      const ordinal =
        content.type === "text"
          ? textOrdinal++
          : content.type === "reasoning"
            ? reasoningOrdinal++
            : 0;
      return projectAssistantContent(message, content, ordinal, context, settledToolInputs);
    });
    const history: AgentSessionHistoryMessage = {
      ...base,
      role: "assistant",
      text: message.content
        .filter((content) => content.type === "text")
        .map((content) => content.text)
        .join(""),
      parts,
      model: { ...modelSelection(message.model), profileId: message.agent },
      reportedModelId: message.model.id,
    };
    if (message.error && message.error.type !== "aborted") {
      const redactError = context?.redactError ?? ((value: string) => value);
      history.error = redactError(message.error.message);
    }
    if (message.time.completed !== undefined && message.finish !== undefined) {
      parts.push({
        kind: "step",
        messageId: message.id,
        partId: `${message.id}:finish`,
        phase: "finish",
        reason: message.finish,
      });
      const durationMs = context?.durations.get(message.id);
      if (isStoppedOpenCodeReply(message) && durationMs !== undefined)
        history.durationMs = durationMs;
    }
    if (message.tokens) history.totalTokens = tokenTotal(message.tokens);
    const generationRate = context?.generationRates.get(message.id);
    if (generationRate !== undefined) history.generationTokensPerSecond = generationRate;
    if (context?.completedReplies.has(message.id)) history.forkPoint = { messageId: message.id };
    return agentSessionHistoryMessageSchema.parse(history);
  }
  if (message.type === "shell" || isShellNotice(message))
    return agentSessionHistoryMessageSchema.parse({
      ...base,
      role: "assistant",
      text: "",
      parts: [projectShellPart(message, context?.shells)],
    });
  if (message.type === "skill")
    return agentSessionHistoryMessageSchema.parse({
      ...base,
      role: "assistant",
      text: "",
      parts: [
        {
          kind: "tool",
          messageId: message.id,
          partId: `${message.id}:skill`,
          callId: message.id,
          tool: "skill",
          toolType: "generic",
          status: "completed",
          input: { name: message.name },
          output: message.text,
          resultContent: [{ kind: "text", text: message.text }],
        },
      ],
    });
  const redactError = context?.redactError ?? ((value: string) => value);
  let text: string;
  switch (message.type) {
    case "system":
    case "synthetic":
      text = message.text;
      break;
    case "compaction":
      text =
        message.status === "completed"
          ? message.summary
          : message.status === "failed"
            ? redactError(message.error.message)
            : "Session compaction is running.";
      break;
    case "idle":
      text =
        message.outcome === "interrupted"
          ? "Turn interrupted."
          : message.outcome === "failed"
            ? message.error?.message !== undefined
              ? redactError(message.error.message)
              : "The turn failed."
            : "Turn completed.";
      break;
    case "agent-switched":
      text = `Agent selected: ${message.agent}`;
      break;
    case "model-switched":
      text = `Model selected: ${message.model.providerID}/${message.model.id}`;
      break;
    case "location-switched":
      text = `Location selected: ${message.location.directory}`;
      break;
    default:
      throw new Error(
        `Unsupported native message type: ${z.object({ type: z.string() }).parse(message).type}. Update OpenDucktor before opening this history.`,
      );
  }
  const history: Extract<AgentSessionHistoryMessage, { role: "system" }> = {
    ...base,
    role: "system",
    text,
    parts: [],
  };
  // OpenCode gives a notice a short description, which its timeline shows in place of the text.
  const title =
    message.type === "synthetic" || message.type === "system"
      ? message.description?.trim()
      : undefined;
  if (title) history.title = title;
  if (message.type === "compaction") {
    const summary = message.status === "completed" ? text.trim() : "";
    if (message.status === "failed") {
      history.notice = { tone: "error", reason: "session_error", title: "Compaction failed" };
    } else {
      const notice: SessionHistoryCompactionNotice = {
        tone: "info",
        reason: "session_compacted",
        title: "Session compaction",
        compactionStatus: message.status,
      };
      if (summary) {
        notice.summary = summary;
      }
      history.notice = notice;
    }
  }
  if (message.type === "idle" && message.outcome === "interrupted")
    history.notice = { tone: "cancelled", reason: "session_interrupted", title: "Interrupted" };
  if (message.type === "idle" && message.outcome === "failed")
    history.notice = { tone: "error", reason: "session_error", title: "Turn failed" };
  return agentSessionHistoryMessageSchema.parse(history);
};

export const assistantPartEvents = (
  externalSessionId: string,
  message: SessionMessageAssistant,
  selection: { type: "text" | "reasoning"; ordinal: number } | { type: "tool"; id: string },
  context?: OpenCodeMessageProjectionContext,
  settledToolInputs?: ReadonlySet<string>,
): AgentEvent[] => {
  const content =
    selection.type === "tool"
      ? message.content.find((part) => part.type === "tool" && part.id === selection.id)
      : message.content.filter((part) => part.type === selection.type).at(selection.ordinal);
  if (!content) return [];
  return projectAssistantContent(
    message,
    content,
    selection.type === "tool" ? 0 : selection.ordinal,
    context,
    settledToolInputs,
  ).map((part): AgentEvent => ({
    type: "assistant_part",
    externalSessionId,
    timestamp: iso(message.time.created),
    part: agentStreamPartSchema.parse(part),
  }));
};

export const messageEvents = (
  externalSessionId: string,
  message: SessionMessageInfo,
  context?: OpenCodeMessageProjectionContext,
  settledToolInputs?: ReadonlySet<string>,
): AgentEvent[] => {
  if (!isVisibleNativeMessage(message, context)) return [];
  const projected = projectMessage(message, context, settledToolInputs);
  const base = { externalSessionId, timestamp: projected.timestamp };
  if (message.type === "idle" && message.outcome === "interrupted")
    return [
      {
        ...base,
        type: "session_idle",
        interruption: { messageId: projected.messageId, message: projected.text },
      },
    ];
  // The error of a failed turn that no reply shows, live and in a baseline after a reconnect.
  if (message.type === "idle" && message.outcome === "failed")
    return [
      { ...base, type: "turn_error", messageId: projected.messageId, message: projected.text },
    ];
  if (projected.role === "user") {
    const user: Extract<AgentEvent, { type: "user_message" }> = {
      ...base,
      type: "user_message",
      messageId: projected.messageId,
      message: projected.text,
      parts: projected.displayParts,
      state: projected.state,
    };
    if (projected.origin) user.origin = projected.origin;
    return [user];
  }
  if (message.type === "compaction") {
    if (message.status === "running") {
      return [
        {
          ...base,
          type: "session_compaction_started",
          messageId: projected.messageId,
          message: projected.text,
        },
      ];
    }
    if (message.status === "completed") {
      const summary =
        projected.role === "system" && projected.notice?.reason === "session_compacted"
          ? projected.notice.summary
          : undefined;
      const event: Extract<AgentEvent, { type: "session_compacted" }> = {
        ...base,
        type: "session_compacted",
        messageId: projected.messageId,
        message: projected.text,
      };
      if (summary) {
        event.summary = summary;
      }
      return [event];
    }
    return [
      {
        ...base,
        type: "turn_error",
        messageId: projected.messageId,
        message: projected.text,
      },
    ];
  }
  if (projected.role === "system") {
    const notice: Extract<AgentEvent, { type: "session_policy_notice" }> = {
      ...base,
      type: "session_policy_notice",
      messageId: projected.messageId,
      message: projected.text,
    };
    if (projected.title) notice.title = projected.title;
    return [notice];
  }
  const events = projected.parts.map((part): AgentEvent => ({
    ...base,
    type: "assistant_part",
    ...(projected.reportedModelId && { reportedModelId: projected.reportedModelId }),
    part,
  }));
  if (isStoppedOpenCodeReply(message)) {
    const completed: Extract<AgentEvent, { type: "assistant_message" }> = {
      externalSessionId,
      timestamp: iso(message.time.completed),
      type: "assistant_message",
      messageId: projected.messageId,
      message: projected.text,
      model: projected.model,
      reportedModelId: projected.reportedModelId,
    };
    if (projected.durationMs !== undefined) completed.durationMs = projected.durationMs;
    if (projected.totalTokens !== undefined) completed.totalTokens = projected.totalTokens;
    if (projected.generationTokensPerSecond !== undefined)
      completed.generationTokensPerSecond = projected.generationTokensPerSecond;
    if (projected.forkPoint !== undefined) completed.forkPoint = projected.forkPoint;
    events.push(completed);
  }
  if (message.type === "assistant" && projected.error)
    events.push({
      ...base,
      type: "turn_error",
      messageId: message.id,
      message: projected.error,
    });
  return events;
};

export const readMessages = async (
  client: OpenCodeClient,
  sessionID: string,
  signal?: AbortSignal,
): Promise<SessionMessageInfo[]> => {
  const messages: SessionMessageInfo[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await client.message.list(
      { sessionID, limit: 100, ...(cursor ? { cursor } : { order: "asc" }) },
      signal ? { signal } : undefined,
    );
    messages.push(...page.data);
    cursor = page.cursor.next ?? undefined;
    if (cursor && seen.has(cursor))
      throw new Error(
        "OpenCode repeated a history cursor. Retry history after updating the selected runtime.",
      );
    if (cursor) seen.add(cursor);
  } while (cursor);
  if (new Set(messages.map((message) => message.id)).size !== messages.length)
    throw new Error(
      "OpenCode returned repeated native message IDs. Retry history after updating the selected runtime.",
    );
  return messages;
};
