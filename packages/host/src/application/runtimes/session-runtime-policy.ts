import {
  type AgentMessageTarget,
  resolveCodexEffectivePolicy,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import type { WorkflowRolePolicy, WorkflowRolePolicyScope } from "@openducktor/core";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import { runtimeQueryError } from "../../ports/runtime-query-error";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import { requireCodexPolicy } from "./codex-session-policy";

type SessionRuntimePolicyDependencies = {
  readonly settingsConfig: Pick<SettingsConfigPort, "readGlobalConfig">;
  /** The role policy that a live session keeps on the runner. */
  readonly readWorkflowRolePolicy: (
    scope: WorkflowRolePolicyScope,
  ) => Effect.Effect<WorkflowRolePolicy, HostError>;
};

/**
 * The history read input of a saved session: its ref with the native policy of its runtime. A
 * Codex session reads with the effective policy of its role.
 */
export const createRuntimeHistoryInput =
  (deps: SessionRuntimePolicyDependencies) =>
  (ref: AgentMessageTarget & { runtimeProfileId?: RuntimeProfileId | undefined }) =>
    Effect.gen(function* () {
      if (ref.runtimeKind === "opencode")
        return {
          ...ref,
          runtimeKind: ref.runtimeKind,
          runtimePolicy: { kind: "opencode" as const },
        };
      if (ref.runtimeKind === "claude")
        return { ...ref, runtimeKind: ref.runtimeKind, runtimePolicy: { kind: "claude" as const } };
      if (ref.runtimeKind === "antigravity")
        return {
          ...ref,
          runtimeKind: ref.runtimeKind,
          runtimePolicy: { kind: "antigravity" as const },
        };
      const scope = ref.sessionScope;
      const config = yield* deps.settingsConfig.readGlobalConfig();
      const writable =
        scope.kind === "workflow" &&
        !(yield* deps.readWorkflowRolePolicy({
          ...scope,
          externalSessionId: ref.externalSessionId,
        })).readOnly;
      const resolution = yield* Effect.try(() =>
        resolveCodexEffectivePolicy(
          config.agentRuntimes.codex,
          scope.kind === "workflow" ? scope.role : null,
          writable,
        ),
      );
      const policy = yield* requireCodexPolicy(resolution);
      return {
        ...ref,
        runtimeKind: ref.runtimeKind,
        runtimePolicy: { kind: "codex" as const, policy },
      };
    }).pipe(
      Effect.mapError((cause) =>
        runtimeQueryError(
          "loadSessionHistory",
          ref,
          "scope_mismatch",
          "Cannot resolve the native session policy.",
          cause,
        ),
      ),
    );
