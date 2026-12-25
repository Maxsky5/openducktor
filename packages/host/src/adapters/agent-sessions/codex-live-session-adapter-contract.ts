import type { WorkflowRolePolicyResolver } from "@openducktor/core";
import type { ReadEnvironment } from "../../ports/user-environment-port";
import type { CodexSessionHistoryPort } from "../../ports/codex-session-history-port";
import type { CodexDirectoryMatcher } from "../codex/codex-directory-identity";
import type {
  CodexAppServerAdapter,
  CodexAppServerAdapterOptions,
  CodexImageGenerationPreparer,
} from "@openducktor/adapters-codex-app-server";
import type {
  RuntimeSessionScope,
  CodexEffectivePolicy,
  RuntimeInstanceSummary,
  RuntimeProfileId,
  RuntimeProfileSettings,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError, HostOperationErrorAggregate } from "../../effect/host-errors";
import type { OpenDucktorMcpServerConfigResolver } from "../mcp/openducktor-mcp-server-config";
import type { AgentSessionRuntimeAdapterPort } from "../../ports/agent-session-live-adapter-port";
import type {
  CodexAppServerPort,
  CodexAppServerStreamEvent,
} from "../../ports/codex-app-server-port";
import type {
  PreparedRuntimeLiveSessionAdapter,
  RuntimeLiveSessionLifecyclePort,
} from "../../ports/runtime-live-session-lifecycle-port";

export type CodexSessionController = Pick<
  CodexAppServerAdapter,
  | "generateText"
  | "generateJson"
  | "listAssetSkills"
  | "readConfigLayers"
  | "startAssetThread"
  | "releaseAssetThread"
  | "listMcpServerStatuses"
  | "startMcpOauthLogin"
  | "subscribeMcpNotifications"
  | "requestSkillCatalogReload"
  | "listSessionMetadataPage"
  | "openExistingSession"
  | "resolveSessionParent"
  | "loadRuntimeCatalog"
  | "searchFiles"
  | "loadSessionHistory"
  | "loadSessionTodos"
  | "loadSessionMcpServers"
  | "loadFileStatus"
  | "resolveGeneratedImageSource"
  | "beginGeneratedImageBatch"
  | "releaseGeneratedImageBatch"
  | "describeGeneratedImages"
  | "settleGeneratedImages"
  | "prepareRuntime"
  | "listLiveSessionSnapshots"
  | "isThreadReadOnly"
  | "readSessionContextUsage"
  | "loadSessionDiff"
  | "replyLiveApproval"
  | "claimDeniedAction"
  | "releaseDeniedActionClaim"
  | "allowDeniedAction"
  | "resolvePendingApproval"
  | "replyLiveQuestion"
  | "replyQuestion"
  | "releaseRuntime"
  | "startSession"
  | "resumeSession"
  | "continueInterruptedTurn"
  | "readLatestUsageLimitStop"
  | "readUsageLimitRecovery"
  | "forkSession"
  | "sendUserMessage"
  | "controlGoal"
  | "pauseGoalForStop"
  | "updateSessionModel"
  | "updateSessionTitle"
  | "stopSession"
  | "stopBackgroundTask"
  | "predictNextPrompt"
  | "releaseSession"
> &
  Partial<Pick<CodexAppServerAdapter, "loadHandoffContextWindow">>;

export type PreparedCodexLiveSessionAdapter = Omit<PreparedRuntimeLiveSessionAdapter, "adapter"> & {
  readonly adapter: AgentSessionRuntimeAdapterPort;
  readonly emitRuntimeEvent: (event: CodexAppServerStreamEvent) => void;
};

type CodexLiveSessionAdapterPreparerOptions = {
  readonly profile: RuntimeProfileSettings;
  readonly loginFolder: string | null;
  readonly profileEnv?: NodeJS.ProcessEnv | undefined;
};

export type CodexLiveSessionAdapterPreparer = (
  runtime: RuntimeInstanceSummary,
  options?: CodexLiveSessionAdapterPreparerOptions,
) => Effect.Effect<PreparedCodexLiveSessionAdapter, HostError>;

export type CreateCodexLiveSessionAdapterPreparerInput = {
  readonly directoriesMatch: CodexDirectoryMatcher;
  readonly prepareImageGenerations: CodexImageGenerationPreparer;
  readonly liveSessionLifecycle: Pick<RuntimeLiveSessionLifecyclePort, "createRuntimeRegistration">;
  readonly codexAppServer: CodexAppServerPort & CodexSessionHistoryPort;
  readonly onBackgroundFailure: (
    failure: HostOperationErrorAggregate,
  ) => Effect.Effect<void, never>;
  /** The Codex policy of a session. A workflow role that writes keeps workspace-write. */
  readonly resolveRuntimePolicy: (input: {
    sessionScope: RuntimeSessionScope;
    /** Null while a start or fork has no runtime identity yet. */
    externalSessionId: string | null;
  }) => Effect.Effect<CodexEffectivePolicy, HostError>;
  /** The tools and workspace access of a workflow role in the task workflow of the session task. */
  readonly resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  /** Resolves the managed MCP server of the workspace of a session. */
  readonly resolveMcpServerConfig: OpenDucktorMcpServerConfigResolver;
  readonly createController?: (options: CodexAppServerAdapterOptions) => CodexSessionController;
  /**
   * The version that the host read from the Codex executable, or `null` when it could not read
   * it. Stopping one background terminal needs a known version.
   */
  readonly readRuntimeVersion: (runtimeProfileId?: RuntimeProfileId) => string | null;
  readonly readEnv: ReadEnvironment;
};
