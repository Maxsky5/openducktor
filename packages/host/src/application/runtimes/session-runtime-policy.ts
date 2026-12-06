import {
  type AgentMessageTarget,
  type AgentSessionScope,
  type CodexEffectivePolicy,
  resolveCodexEffectivePolicy,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import type { WorkflowRolePolicyResolver } from "@openducktor/core";
import { Effect } from "effect";
import { type HostError, toHostOperationError } from "../../effect/host-errors";
import { runtimeQueryError } from "../../ports/runtime-query-error";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import { requireCodexPolicy } from "./codex-session-policy";

type SessionRuntimePolicyDependencies = {
  readonly settingsConfig: Pick<SettingsConfigPort, "readGlobalConfig">;
  readonly resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
};

/**
 * The Codex policy of a session. A workflow role that writes keeps workspace-write; a chat and a
 * read-only role get the policy of the settings without a role. A role sandbox that the role
 * cannot use fails the session.
 */
export const createCodexSessionPolicyResolver =
  (deps: SessionRuntimePolicyDependencies) =>
  (input: {
    sessionScope: AgentSessionScope;
    /** Null while a start or fork has no runtime identity yet. */
    externalSessionId: string | null;
  }): Effect.Effect<CodexEffectivePolicy, HostError> =>
    deps.settingsConfig.readGlobalConfig().pipe(
      Effect.flatMap(({ agentRuntimes: { codex } }) =>
        Effect.try({
          try: () => {
            const scope = input.sessionScope;
            if (scope.kind !== "workflow") return resolveCodexEffectivePolicy(codex, null, false);
            const writes = !deps.resolveWorkflowRolePolicy({
              ...scope,
              externalSessionId: input.externalSessionId,
            }).readOnly;
            return resolveCodexEffectivePolicy(codex, scope.role, writes);
          },
          catch: (cause) => toHostOperationError(cause, "codex.resolve-runtime-policy"),
        }).pipe(Effect.flatMap(requireCodexPolicy)),
      ),
    );

/**
 * The history read input of a saved session: its ref with the native policy of its runtime. A
 * Codex session reads with the effective policy of its role.
 */
export const createRuntimeHistoryInput = (deps: SessionRuntimePolicyDependencies) => {
  const codexPolicy = createCodexSessionPolicyResolver(deps);
  return (ref: AgentMessageTarget & { runtimeProfileId?: RuntimeProfileId | undefined }) => {
    switch (ref.runtimeKind) {
      case "opencode":
        return Effect.succeed({
          ...ref,
          runtimeKind: "opencode" as const,
          runtimePolicy: { kind: "opencode" as const },
        });
      case "claude":
        return Effect.succeed({
          ...ref,
          runtimeKind: "claude" as const,
          runtimePolicy: { kind: "claude" as const },
        });
      case "antigravity":
        return Effect.succeed({
          ...ref,
          runtimeKind: "antigravity" as const,
          runtimePolicy: { kind: "antigravity" as const },
        });
      case "codex":
        return codexPolicy(ref).pipe(
          Effect.map((policy) => ({
            ...ref,
            runtimeKind: "codex" as const,
            runtimePolicy: { kind: "codex" as const, policy },
          })),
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
    }
  };
};
