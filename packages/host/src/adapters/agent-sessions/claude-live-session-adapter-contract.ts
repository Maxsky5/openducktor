import type { RuntimeInstanceSummary } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { ClaudeAgentSdkService } from "../../application/runtimes/claude-agent-sdk-service";
import type { RuntimeProfileLaunchSettings } from "../../domain/runtimes/runtime-profile-launch-fields";
import type { RuntimeWorkingDirectoryDependencies } from "../../application/runtimes/runtime-working-directory";
import type { HostError } from "../../effect/host-errors";
import type { AgentSessionRuntimeAdapterPort } from "../../ports/agent-session-live-adapter-port";
import type { AgentTextGenerationPort } from "../../ports/agent-text-generation-port";
import type {
  PreparedRuntimeLiveSessionAdapter,
  RuntimeLiveSessionLifecyclePort,
} from "../../ports/runtime-live-session-lifecycle-port";
import type { ClaudeSessionContext, ClaudeSessionStore } from "../claude/claude-agent-sdk-types";
import type { ClaudeSdkHelpers } from "../claude/claude-sdk-helper-client";
import type { ClaudeAgentSdkEventHub } from "./claude-live-session-event-hub";

export type PreparedClaudeLiveSessionAdapter = Omit<
  PreparedRuntimeLiveSessionAdapter,
  "adapter"
> & {
  readonly adapter: AgentSessionRuntimeAdapterPort;
};

export type ClaudeLiveSessionAdapterPreparer = (
  runtime: RuntimeInstanceSummary,
  executablePath: string,
  launch?: RuntimeProfileLaunchSettings,
) => Effect.Effect<PreparedRuntimeLiveSessionAdapter, HostError>;

export type ClaudeRuntimeSessionAdapterPreparer = (
  runtime: RuntimeInstanceSummary,
) => Effect.Effect<PreparedClaudeLiveSessionAdapter, HostError>;

export type CreateClaudeLiveSessionAdapterPreparerInput = {
  readonly eventHub: ClaudeAgentSdkEventHub;
  readonly runtimeServices: {
    readonly textGeneration: AgentTextGenerationPort;
    readonly agentAssets: import("../../ports/runtime-agent-asset-port").RuntimeAgentAssetPort;
  };
  readonly liveSessionLifecycle: Pick<RuntimeLiveSessionLifecyclePort, "createRuntimeRegistration">;
  readonly service: Pick<
    ClaudeAgentSdkService,
    | "inspectSessionForImport"
    | "resolveSessionParent"
    | "loadRuntimeCatalog"
    | "loadToolCatalog"
    | "searchFiles"
    | "loadSessionHistory"
    | "loadSessionTodos"
    | "loadSessionMcpServers"
    | "createUsageLimitStopReader"
    | "loadSessionDiff"
    | "loadFileStatus"
    | "continueInterruptedTurn"
    | "dispose"
    | "forkSession"
    | "loadSessionContextUsage"
    | "prepareApprovalReply"
    | "resolvePendingApproval"
    | "prepareQuestionReply"
    | "releaseSession"
    | "resumeSession"
    | "sendUserMessage"
    | "startSession"
    | "stopSession"
    | "stopSessionsForRuntime"
    | "updateSessionModel"
    | "updateSessionTitle"
  >;
  readonly sessionStore: {
    get(externalSessionId: string): ClaudeSessionContext | undefined;
    isLatest(session: ClaudeSessionContext): boolean;
  } & Pick<ClaudeSessionStore, "stopBackgroundTask">;
  readonly sdkHelpers?: Pick<ClaudeSdkHelpers, "listSessions" | "getSessionMessages">;
  readonly workingDirectoryDependencies: RuntimeWorkingDirectoryDependencies;
};
