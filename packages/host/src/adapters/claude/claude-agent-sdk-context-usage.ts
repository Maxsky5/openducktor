import type { LoadAgentSessionHistoryInput } from "@openducktor/core";
import { Effect } from "effect";
import { redactError } from "../../domain/runtimes/secret-redaction";
import { errorMessage, HostOperationError } from "../../effect/host-errors";
import { loadClaudeDetachedSessionContextUsage } from "./claude-agent-sdk-detached-context";
import { requireClaudeOpenDucktorMcpForScope } from "./claude-agent-sdk-session-policy";
import { assertClaudeSessionRef } from "./claude-agent-sdk-session-shape";
import type {
  ClaudeAgentSdkEvent,
  ClaudeAgentSdkEventEmitter,
  ClaudeSession,
  ClaudeSessionStore,
  CreateClaudeAgentSdkServiceInput,
} from "./claude-agent-sdk-types";
import { parseClaudeTranscriptTarget } from "./claude-agent-sdk-subagent-transcripts";
import { contextUsageFromClaudeControlResponse } from "./claude-agent-sdk-usage";
import { fromPromise, withTimeout } from "./claude-agent-sdk-utils";
import type { ClaudeSdkMessageProjection } from "./claude-agent-sdk-message-projection";

export const CLAUDE_CONTEXT_USAGE_TIMEOUT_MS = 30_000;
const CONTEXT_USAGE_REFRESH_MIN_INTERVAL_MS = process.env.NODE_ENV === "test" ? 0 : 250;

type ContextUsageRefreshState = {
  inFlight: boolean;
  promise?: Promise<void>;
  queuedTimestamp?: string;
};

type EmitContextUsageInput = {
  externalSessionId: string;
  query: Pick<ClaudeSession["query"], "getContextUsage">;
  timestamp: string;
  emit: (event: ClaudeAgentSdkEvent) => void;
};

type LiveContextUsageRefreshInput = {
  emit: ClaudeAgentSdkEventEmitter;
  onBackgroundFailure: CreateClaudeAgentSdkServiceInput["onBackgroundFailure"];
  session: ClaudeSession;
  timestamp: string;
};

type ClaudeContextUsageResponse = Pick<
  Awaited<ReturnType<ClaudeSession["query"]["getContextUsage"]>>,
  "apiUsage" | "categories" | "maxTokens" | "totalTokens"
>;

const refreshStates = new WeakMap<ClaudeSession, ContextUsageRefreshState>();

const waitBeforeNextContextUsageRefresh = async (): Promise<void> => {
  if (CONTEXT_USAGE_REFRESH_MIN_INTERVAL_MS <= 0) {
    return;
  }
  await new Promise<void>((resolve) => setTimeout(resolve, CONTEXT_USAGE_REFRESH_MIN_INTERVAL_MS));
};

/**
 * The count of the fixed content can be larger than its estimate, mostly for text that is not in a
 * Latin script. In measurements with a dense tokenizer, it stayed below twice the estimate.
 */
const FIXED_CONTENT_ESTIMATE_MARGIN = 2;

/**
 * Claude reports the larger of the last measured request and the size of the current fixed
 * content, such as tools and memory files. A summary estimates that size. The measured request
 * decides the total only when it is larger than the fixed content can be.
 */
const isMeasuredContextUsage = ({
  apiUsage,
  categories,
  totalTokens,
}: ClaudeContextUsageResponse): boolean => {
  if (!apiUsage) return false;
  const measuredTokens =
    apiUsage.input_tokens + apiUsage.cache_creation_input_tokens + apiUsage.cache_read_input_tokens;
  const messageTokens = categories.find(({ id }) => id === "messages")?.tokens ?? 0;
  const estimatedFixedTokens = totalTokens - messageTokens;
  return measuredTokens >= FIXED_CONTENT_ESTIMATE_MARGIN * estimatedFixedTokens;
};

/**
 * Reads the context usage of a session. Full detail sends a token count request for each tool,
 * agent, and memory file, so the read uses it only when a summary has no exact total. A caller
 * that accepts an estimate passes `summary`.
 */
export const readClaudeContextUsageFromQuery = async (
  sdkQuery: {
    getContextUsage(options?: { detail: "summary" }): Promise<ClaudeContextUsageResponse>;
  },
  detail?: "summary",
): Promise<{ usedTokens: number; maxTokens: number } | null> => {
  const read = (response: Promise<ClaudeContextUsageResponse>) =>
    withTimeout(
      response,
      CLAUDE_CONTEXT_USAGE_TIMEOUT_MS,
      "Claude Agent SDK context usage read timed out.",
    );
  const summary = await read(sdkQuery.getContextUsage({ detail: "summary" }));
  const contextUsage = contextUsageFromClaudeControlResponse(
    detail === "summary" || isMeasuredContextUsage(summary)
      ? summary
      : await read(sdkQuery.getContextUsage()),
  );
  if (contextUsage.usedTokens === undefined || contextUsage.maxTokens === undefined) {
    return null;
  }
  return {
    usedTokens: contextUsage.usedTokens,
    maxTokens: contextUsage.maxTokens,
  };
};

const emitClaudeContextUsageFromQuery = async ({
  emit,
  externalSessionId,
  query: sdkQuery,
  timestamp,
}: EmitContextUsageInput): Promise<void> => {
  const contextUsage = await readClaudeContextUsageFromQuery(sdkQuery);
  if (!contextUsage) {
    return;
  }
  emit({
    type: "session_context_updated",
    externalSessionId,
    timestamp,
    totalTokens: contextUsage.usedTokens,
    contextWindow: contextUsage.maxTokens,
  });
};

const emitContextRefreshError = ({
  emit,
  error,
  session,
  timestamp,
}: {
  emit: ClaudeAgentSdkEventEmitter;
  error: unknown;
  session: ClaudeSession;
  timestamp: string;
}): void => {
  const redact = session.redact ?? ((text: string) => text);
  const message = redact(error instanceof Error ? error.message : String(error));
  emit(session, {
    type: "session_context_error",
    externalSessionId: session.externalSessionId,
    timestamp,
    message,
  });
  console.warn(
    `Failed to refresh Claude context usage for session '${session.externalSessionId}': ${message}`,
  );
};

const refreshClaudeLiveContextUsage = async ({
  emit,
  session,
  timestamp,
}: Pick<LiveContextUsageRefreshInput, "emit" | "session" | "timestamp">): Promise<void> => {
  await emitClaudeContextUsageFromQuery({
    externalSessionId: session.externalSessionId,
    query: session.query,
    timestamp,
    emit: (event) => emit(session, event),
  });
};

const reportContextRefreshFailure = (
  cause: unknown,
  session: ClaudeSession,
  onBackgroundFailure: CreateClaudeAgentSdkServiceInput["onBackgroundFailure"],
): void => {
  const redact = session.redact ?? ((text: string) => text);
  Effect.runFork(
    onBackgroundFailure(
      new HostOperationError({
        operation: "claudeRuntime.refreshLiveContextUsage",
        message: `Failed to publish Claude context refresh failure for session '${session.externalSessionId}': ${redact(errorMessage(cause))}`,
        cause: redactError(cause, redact),
        details: { externalSessionId: session.externalSessionId },
      }),
    ),
  );
};

export const scheduleClaudeLiveContextUsageRefresh = ({
  emit,
  onBackgroundFailure,
  session,
  timestamp,
}: LiveContextUsageRefreshInput): void => {
  const existing = refreshStates.get(session);
  if (existing?.inFlight) {
    existing.queuedTimestamp = timestamp;
    return;
  }

  const state: ContextUsageRefreshState = { inFlight: true };
  refreshStates.set(session, state);

  const refreshPromise = (async () => {
    let nextTimestamp: string | undefined = timestamp;
    while (nextTimestamp !== undefined) {
      const currentTimestamp = nextTimestamp;
      nextTimestamp = undefined;
      try {
        await refreshClaudeLiveContextUsage({ emit, session, timestamp: currentTimestamp });
      } catch (error) {
        emitContextRefreshError({ emit, error, session, timestamp: currentTimestamp });
      }
      if (state.queuedTimestamp !== undefined) {
        nextTimestamp = state.queuedTimestamp;
        delete state.queuedTimestamp;
        await waitBeforeNextContextUsageRefresh();
      }
    }
  })();
  state.promise = refreshPromise.finally(() => {
    state.inFlight = false;
    refreshStates.delete(session);
  });
  void state.promise.catch((cause) => {
    reportContextRefreshFailure(cause, session, onBackgroundFailure);
  });
};

export const flushClaudeLiveContextUsageRefresh = async (session: ClaudeSession): Promise<void> => {
  await refreshStates.get(session)?.promise;
};

const readStreamEventType = (message: ClaudeSdkMessageProjection): string | undefined =>
  message.type === "stream_event" ? message.event.type : undefined;

export const shouldRefreshClaudeContextUsageForMessage = (
  message: ClaudeSdkMessageProjection,
): boolean => {
  if (message.type === "assistant" || message.type === "user") {
    return true;
  }
  if (message.type === "result") {
    return message.stop_reason !== "tool_use";
  }
  return readStreamEventType(message) === "message_stop";
};

export type ClaudeContextUsageDependencies = {
  loadDetachedSessionContextUsage: (
    input: Omit<Parameters<typeof loadClaudeDetachedSessionContextUsage>[0], "createQuery">,
  ) => ReturnType<typeof loadClaudeDetachedSessionContextUsage>;
};

export const loadClaudeSessionContextUsage = ({
  input,
  serviceInput,
  dependencies,
  sessionStore,
}: {
  input: LoadAgentSessionHistoryInput;
  serviceInput: CreateClaudeAgentSdkServiceInput;
  dependencies: ClaudeContextUsageDependencies;
  sessionStore: ClaudeSessionStore;
}) =>
  Effect.gen(function* () {
    const target = parseClaudeTranscriptTarget(input.externalSessionId);
    if (target.subpath) {
      return null;
    }
    const session = sessionStore.get(target.sessionId);
    if (session) {
      return yield* fromPromise("claudeRuntime.loadSessionContextUsage", async () => {
        assertClaudeSessionRef(
          session,
          { ...input, externalSessionId: session.externalSessionId },
          "load session context usage",
        );
        if (input.sessionScope) {
          await requireClaudeOpenDucktorMcpForScope(input.sessionScope, session.query, {
            externalSessionId: session.externalSessionId,
            runtimeId: session.runtimeId,
          });
        }
        const usage = await readClaudeContextUsageFromQuery(session.query, input.contextDetail);
        return usage ? { totalTokens: usage.usedTokens, contextWindow: usage.maxTokens } : null;
      });
    }
    const detachedUsageInput: Parameters<
      ClaudeContextUsageDependencies["loadDetachedSessionContextUsage"]
    >[0] = {
      claudeExecutablePath: serviceInput.claudeExecutablePath,
      externalSessionId: target.sessionId,
      workingDirectory: input.workingDirectory,
    };
    if (serviceInput.processEnv) {
      detachedUsageInput.processEnv = serviceInput.processEnv;
    }
    if (serviceInput.profileArguments) {
      detachedUsageInput.profileArguments = serviceInput.profileArguments;
    }
    if (serviceInput.redact) {
      detachedUsageInput.redact = serviceInput.redact;
    }
    return yield* fromPromise("claudeRuntime.loadSessionContextUsage", () =>
      dependencies.loadDetachedSessionContextUsage(detachedUsageInput),
    );
  });
