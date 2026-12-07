import type {
  OpenCodeRuntimeConnection,
  PrepareOpencodeSessionRuntime,
} from "@openducktor/adapters-opencode-sdk";
import type { RuntimeInstanceSummary } from "@openducktor/contracts";
import type { WorkflowRolePolicyResolver } from "@openducktor/core";
import type { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { AgentSessionRuntimeAdapterPort } from "../../ports/agent-session-live-adapter-port";
import type {
  PreparedRuntimeLiveSessionAdapter,
  RuntimeLiveSessionLifecyclePort,
} from "../../ports/runtime-live-session-lifecycle-port";
import type { WorkflowDesignerApprovalLedger } from "../../application/mcp/workflows/designer-approval-ledger";
import type { OpenCodeAgentAssetFactory } from "../agent-assets/opencode-agent-asset-behavior";

export type PreparedOpenCodeLiveSessionAdapter = Omit<
  PreparedRuntimeLiveSessionAdapter,
  "adapter"
> & {
  readonly adapter: AgentSessionRuntimeAdapterPort;
};

/** Receives the loss of live observation before release, and a later failed release. */
export type OpenCodeLiveSessionObserver = {
  readonly onObservationLost: (message: string) => void;
  readonly onCleanupFailed: (message: string) => void;
};

type OpenCodeLiveSessionAdapterPreparerOptions = {
  readonly globalConfigDirectory?: string;
  readonly processEnv?: NodeJS.ProcessEnv | undefined;
};

export type OpenCodeLiveSessionAdapterPreparer = (
  runtime: RuntimeInstanceSummary,
  observer: OpenCodeLiveSessionObserver,
  connection: OpenCodeRuntimeConnection,
  options?: OpenCodeLiveSessionAdapterPreparerOptions,
) => Effect.Effect<PreparedRuntimeLiveSessionAdapter, HostError>;

export type OpenCodeRuntimeSessionAdapterPreparer = (
  runtime: RuntimeInstanceSummary,
  observer: OpenCodeLiveSessionObserver,
  connection: OpenCodeRuntimeConnection,
  options?: OpenCodeLiveSessionAdapterPreparerOptions,
) => Effect.Effect<PreparedOpenCodeLiveSessionAdapter, HostError>;

export type CreateOpenCodeLiveSessionAdapterPreparerInput = {
  readonly liveSessionLifecycle: Pick<
    RuntimeLiveSessionLifecyclePort,
    "releaseRuntime" | "createRuntimeRegistration"
  >;
  readonly prepareRuntime: PrepareOpencodeSessionRuntime;
  readonly resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  readonly createAgentAssets: OpenCodeAgentAssetFactory;
  readonly designerApprovals: Pick<WorkflowDesignerApprovalLedger, "record" | "endSession">;
};
