import {
  type RuntimeKind,
  type RuntimeSessionScope,
  type SubagentBinding,
  type SubagentNativePolicy,
  ODT_HTML_PREVIEW_TOOL_NAME,
  ODT_MCP_TOOL_NAMES,
  isOdtBrowserToolName,
  isOdtRoutineChangeToolName,
  resolveAntigravitySessionMode,
  resolveClaudePolicy,
  resolveCodexEffectivePolicy,
} from "@openducktor/contracts";
import {
  ODT_CALLER_TASK_TOOL_NAMES,
  type ServerAgentRuntimes,
} from "@openducktor/contracts/runner-link";
import type { WorkflowRolePolicy } from "@openducktor/core";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";

const reserved = new Set<string>(ODT_CALLER_TASK_TOOL_NAMES);

export function nativeSessionPolicy(
  settings: ServerAgentRuntimes,
  kind: RuntimeKind,
  scope: RuntimeSessionScope,
  readOnly: boolean,
): Effect.Effect<SubagentNativePolicy, HostValidationError> {
  const role = scope.kind === "workflow" ? scope.role : null;
  switch (kind) {
    case "codex": {
      const resolved = resolveCodexEffectivePolicy(settings.codex, role, !readOnly);
      if (!resolved.ok)
        return Effect.fail(
          new HostValidationError({ field: "sandboxMode", message: resolved.problem }),
        );
      const { adjustmentReason: _, ...policy } = resolved.policy;
      return Effect.succeed({ kind, policy });
    }
    case "claude":
      return Effect.succeed({ kind, policy: resolveClaudePolicy(settings.claude, role).settings });
    case "opencode":
      return Effect.succeed({
        kind,
        policy: [
          ...settings.opencode.defaults.rules,
          ...(role ? (settings.opencode.roleOverrides[role]?.rules ?? []) : []),
        ],
      });
    case "antigravity":
      return Effect.succeed({
        kind,
        policy: { mode: resolveAntigravitySessionMode(settings.antigravity, role) },
      });
  }
}

const restrictsNetwork = ({ kind, policy }: SubagentNativePolicy) => {
  switch (kind) {
    case "codex":
      return !policy.commandNetworkAccess && policy.sandboxMode !== "danger-full-access";
    case "claude":
      return !!(
        policy.sandbox?.enabled ||
        policy.permissions?.deny?.length ||
        policy.permissions?.ask?.length
      );
    case "opencode":
      return !(
        policy.some((rule) => rule.permission === "*" && rule.pattern === "*") &&
        policy.every((rule) => rule.action === "allow")
      );
    case "antigravity":
      return false;
  }
};

export function inheritedPolicy(
  role: WorkflowRolePolicy | null,
  policy: SubagentNativePolicy,
  ...inherited: (SubagentBinding | undefined)[]
): SubagentBinding {
  const bindings = inherited.filter((binding) => binding !== undefined);
  const readOnly = Boolean(
    role?.readOnly ||
    bindings.some((binding) => binding.rolePolicy.readOnly) ||
    (policy.kind === "codex" && policy.policy.sandboxMode === "read-only"),
  );
  const restrictBrowser = readOnly || restrictsNetwork(policy);
  const tools = (role?.tools ?? ODT_MCP_TOOL_NAMES).filter(
    (tool) =>
      !reserved.has(tool) &&
      !isOdtRoutineChangeToolName(tool) &&
      !(restrictBrowser && (isOdtBrowserToolName(tool) || tool === ODT_HTML_PREVIEW_TOOL_NAME)) &&
      bindings.every(
        (binding) => binding.rolePolicy.tools.includes(tool) && binding.mcpTools.includes(tool),
      ),
  );
  return { rolePolicy: { tools, readOnly }, native: [policy], mcpTools: [...tools] };
}
