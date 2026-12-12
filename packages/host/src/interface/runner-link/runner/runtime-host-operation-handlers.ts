import type { HostMcpBridgeStatus } from "@openducktor/contracts";
import type { RUNTIME_HOST_OPERATIONS } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { JSONType, z } from "zod";
import { AGENT_JSON_ANSWERS } from "../../../application/runtimes/agent-json-answers";
import type {
  RunnerRuntimeService,
  RuntimeSettingsChangePort,
  RuntimeSettingsCheckResult,
} from "../../../application/runtimes/host-runtime-service";
import { HostInvariantError, type HostError } from "../../../effect/host-errors";
import type { OperationHandlers } from "../runner-link-operations";
import { createAgentRuntimeToolCommandHandlers } from "../../commands/agent-runtime-query-command-handlers";
import { createAgentSessionLiveReadCommandHandlers } from "../../commands/agent-session-live-command-handlers";
import { createRuntimeLifecycleCommandHandlers } from "../../commands/runtime-command-handlers";
import type { AgentTextGenerationPort } from "../../../ports/agent-text-generation-port";
import type { ClaudeToolCatalogPort } from "../../../ports/claude-tool-catalog-port";
import type { NodeRunnerLiveDeps } from "./live-operation-handlers";

/** The shared runtimes of the runner as the server reaches them, and the runtime model work. */
export type NodeRunnerRuntimeHost = {
  readonly runtime: RunnerRuntimeService;
  readonly settingsChanges: RuntimeSettingsChangePort;
  readonly textGeneration: AgentTextGenerationPort;
  readonly claudeToolCatalog: ClaudeToolCatalogPort;
  /** The checkout folder of a workspace on this runner. */
  readonly checkoutPath: (workspaceId: string) => Effect.Effect<string, HostError>;
};

type HeldChange = {
  check: (confirmation: string | undefined) => Effect.Effect<RuntimeSettingsCheckResult, HostError>;
  checked: RuntimeSettingsCheckResult | null;
};

const unknownChange = () =>
  new HostInvariantError({
    invariant: "runtime_settings_change_held",
    message: "The runner holds no such runtime settings change. Save the settings again.",
  });

/**
 * Holds the settings changes of the server. Each change keeps its reservation for the life of its
 * `runtimeHost.holdSettingsChange` call, so the server writes its settings between the check and
 * the apply. A cancel of the call or a closed link ends the change.
 */
const createSettingsChangeHolds = (changes: RuntimeSettingsChangePort) => {
  const held = new Map<string, HeldChange>();
  const take = (changeId: string) =>
    Effect.suspend(() => {
      const change = held.get(changeId);
      return change ? Effect.succeed(change) : Effect.fail(unknownChange());
    });
  return {
    hold: (
      change: Parameters<RuntimeSettingsChangePort["withChange"]>[0],
      emit: ((event: { type: "reserved"; changeId: string }) => void) | undefined,
    ) =>
      // The reservation fails before `use` runs when a lifecycle action holds a profile.
      changes.withChange(change, ({ check }) =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            const changeId = crypto.randomUUID();
            held.set(changeId, { check, checked: null });
            return changeId;
          }),
          (changeId) =>
            Effect.sync(() => emit?.({ type: "reserved", changeId })).pipe(
              Effect.andThen(Effect.never),
            ),
          (changeId) => Effect.sync(() => held.delete(changeId)),
        ),
      ),
    check: (changeId: string, confirmation: string | null) =>
      take(changeId).pipe(
        Effect.flatMap((change) =>
          change.check(confirmation ?? undefined).pipe(
            Effect.tap((result) =>
              Effect.sync(() => {
                change.checked = result;
              }),
            ),
          ),
        ),
        Effect.map((result) =>
          result.type === "accepted" ? { type: "accepted" as const } : result,
        ),
      ),
    apply: (changeId: string) =>
      take(changeId).pipe(
        Effect.flatMap((change) =>
          change.checked?.type === "accepted"
            ? change.checked.apply
            : Effect.fail(
                new HostInvariantError({
                  invariant: "runtime_settings_change_checked",
                  message: "The runtime settings change was not accepted before its apply.",
                }),
              ),
        ),
      ),
  };
};

/** Runs the runtime operations of the server with the shared runtimes of the runner. */
export const createRuntimeHostOperationHandlers = ({
  runtimeHost,
}: Pick<NodeRunnerLiveDeps, "runtimeHost">): OperationHandlers<typeof RUNTIME_HOST_OPERATIONS> => {
  const settingsChanges = createSettingsChangeHolds(runtimeHost.settingsChanges);
  return {
    "runtimeHost.previewSettingsChange": ({ change }) =>
      runtimeHost.settingsChanges.preview(change),
    "runtimeHost.holdSettingsChange": ({ change }, _signal, emit) =>
      settingsChanges.hold(change, emit),
    "runtimeHost.checkSettingsChange": ({ changeId, confirmation }) =>
      settingsChanges.check(changeId, confirmation),
    "runtimeHost.applySettingsChange": ({ changeId }) => settingsChanges.apply(changeId),
    "textGeneration.generateJson": ({ input, repoPath, answer }) => {
      const answerSchema: z.ZodType<JSONType> = AGENT_JSON_ANSWERS[answer];
      return runtimeHost.textGeneration
        .generateJson({ ...input, repoPath, answerSchema })
        .pipe(Effect.map((generated) => ({ answer: generated })));
    },
  };
};

/** The client commands of the runtimes and the live sessions that run on the runner. */
export const createRuntimeHostRunnerCommands = (
  { live, runtimeHost }: Pick<NodeRunnerLiveDeps, "live" | "runtimeHost">,
  mcpBridge: { status(): HostMcpBridgeStatus },
) => ({
  ...createRuntimeLifecycleCommandHandlers(runtimeHost.runtime, mcpBridge),
  ...createAgentRuntimeToolCommandHandlers(runtimeHost.claudeToolCatalog, (input) =>
    runtimeHost
      .checkoutPath(input.workspaceId)
      .pipe(
        Effect.flatMap((repoPath) => runtimeHost.textGeneration.generate({ ...input, repoPath })),
      ),
  ),
  ...createAgentSessionLiveReadCommandHandlers(live),
});
