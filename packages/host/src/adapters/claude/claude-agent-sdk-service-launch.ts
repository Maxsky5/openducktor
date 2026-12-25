import { availableParallelism } from "node:os";
import { Effect, Exit, Semaphore } from "effect";
import { toHostOperationError } from "../../effect/host-errors";
import type { WorkspaceFileSearch } from "../file-search/workspace-file-search";
import { resolveOpenDucktorMcpCommand } from "../mcp/openducktor-mcp-command";
import { releaseClaudeFileSearchIfUnused } from "./claude-agent-sdk-file-search";
import {
  createClaudeAgentSdkSession,
  type CreateClaudeAgentSdkSessionInput,
} from "./claude-agent-sdk-session-factory";
import {
  type ClaudeSessionLaunchInput,
  loadClaudeSessionLaunchState,
} from "./claude-agent-sdk-session-policy";
import type {
  ClaudeLiveEvent,
  ClaudeSessionContext,
  ClaudeSessionInput,
  ClaudeSessionStore,
  CreateClaudeAgentSdkServiceInput,
} from "./claude-agent-sdk-types";
import { fromPromise } from "./claude-agent-sdk-utils";
import type { ClaudeTranscriptReadOwner } from "./claude-transcript-read-owner";

/**
 * Claude waits at most 5 s for the OpenDucktor MCP server, and a session without it cannot start.
 * On a slow machine, more than two starts at once exceed this time much more often than one start.
 */
const MAX_PARALLEL_STARTS = availableParallelism() < 4 ? 1 : 2;

/** Limits the Claude processes of one runtime that start at once. */
export const createStartLimit = (): Semaphore.Semaphore =>
  Semaphore.makeUnsafe(MAX_PARALLEL_STARTS);

export const launchClaudeServiceSession = ({
  serviceInput,
  fileSearch,
  historyReader,
  sessionStore,
  now,
  randomId,
  emit,
  input,
  runtimeId,
  sessionInput,
  onContinuationAdmission,
}: {
  serviceInput: CreateClaudeAgentSdkServiceInput;
  fileSearch: WorkspaceFileSearch;
  historyReader: ClaudeTranscriptReadOwner;
  sessionStore: ClaudeSessionStore;
  now: () => string;
  randomId: () => string;
  emit: (session: ClaudeSessionContext, event: ClaudeLiveEvent) => void;
  input: ClaudeSessionInput;
  runtimeId: string;
  sessionInput: ClaudeSessionLaunchInput;
  onContinuationAdmission?: () => void;
}) =>
  Effect.gen(function* () {
    const { claudePolicy, initialTodos } = yield* loadClaudeSessionLaunchState(
      input,
      sessionInput,
      serviceInput.launchPolicy,
      historyReader,
    );
    const launchSessionInput = { ...sessionInput, claudePolicy };
    const mcpCommand = yield* resolveOpenDucktorMcpCommand({
      runtimeDistribution: serviceInput.runtimeDistribution,
      toolDiscovery: serviceInput.toolDiscovery,
    }).pipe(
      Effect.mapError((cause) =>
        toHostOperationError(cause, "claudeRuntime.resolveMcpCommand", {
          runnerId: input.runnerId,
          workspaceId: input.workspaceId,
        }),
      ),
    );
    const mcpBridgeConnection = yield* serviceInput.resolveMcpBridgeConnection(input.workspaceId);
    const checkoutPath = yield* serviceInput.resolveCheckoutPath(input.workspaceId);
    yield* fromPromise("claudeRuntime.prewarmFileSearch", async () => {
      fileSearch.prewarm(input.workingDirectory);
    });
    const createSessionInput: CreateClaudeAgentSdkSessionInput = {
      checkoutPath,
      emit,
      initialTodos,
      input,
      now,
      randomId,
      resolvedDependencies: {
        claudeExecutablePath: serviceInput.claudeExecutablePath,
        mcpBridgeConnection,
        mcpCommand,
      },
      runtimeId,
      serviceInput,
      sessionInput: launchSessionInput,
      sessionStore,
    };
    if (onContinuationAdmission) {
      createSessionInput.onContinuationAdmission = onContinuationAdmission;
    }
    return yield* fromPromise("claudeRuntime.createSession", (startSignal) =>
      createClaudeAgentSdkSession({ ...createSessionInput, startSignal }),
    ).pipe(
      Effect.onExit((exit) =>
        Exit.isFailure(exit)
          ? Effect.sync(() => {
              releaseClaudeFileSearchIfUnused({
                fileSearch,
                sessionStore,
                workingDirectory: input.workingDirectory,
              });
            })
          : Effect.void,
      ),
    );
  });
