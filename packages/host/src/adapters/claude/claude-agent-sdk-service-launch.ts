import { Effect } from "effect";
import { toHostOperationError } from "../../effect/host-errors";
import type { WorkspaceFileSearch } from "../file-search/workspace-file-search";
import { resolveOpenDucktorMcpCommand } from "../mcp/openducktor-mcp-command";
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
          repoPath: input.repoPath,
        }),
      ),
    );
    const mcpBridgeConnection = yield* serviceInput.resolveMcpBridgeConnection(
      input.repoPath,
      input.sessionScope?.workspaceId,
    );
    yield* fromPromise("claudeRuntime.prewarmFileSearch", async () => {
      fileSearch.prewarm(input.workingDirectory);
    });
    const createSessionInput: CreateClaudeAgentSdkSessionInput = {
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
    return yield* fromPromise("claudeRuntime.createSession", () =>
      createClaudeAgentSdkSession(createSessionInput),
    );
  });
