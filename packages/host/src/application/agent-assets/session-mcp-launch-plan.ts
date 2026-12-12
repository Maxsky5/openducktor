import type { SessionMcpLaunchPlan } from "@openducktor/contracts";
import type { AgentSessionMcpDefinition, AgentSessionMcpLaunchPlan } from "@openducktor/core";
import type { JSONType } from "zod";

/** The native entry as the JSON that a runtime gets, as `JSON.stringify` writes a TOML date. */
const toJsonDefinition = (definition: AgentSessionMcpDefinition): Record<string, JSONType> =>
  JSON.parse(JSON.stringify(definition));

/** A launch plan as the JSON that crosses the runner link. */
export const toJsonMcpPlan = (plan: AgentSessionMcpLaunchPlan): SessionMcpLaunchPlan => ({
  onRuntimeFailure: plan.onRuntimeFailure,
  overrides: plan.overrides.map(({ name, enabled, definition }) => ({
    name,
    enabled,
    definition: definition === null ? null : toJsonDefinition(definition),
  })),
});
