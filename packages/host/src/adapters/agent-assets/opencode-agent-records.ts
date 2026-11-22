import type { AgentAssetRecord } from "../../ports/runtime-agent-asset-port";
import type { Context } from "./opencode-asset-settings";
import { apiRecord, NO_RUNTIME_TOGGLE } from "./runtime-agent-asset-adapter";

export const primaryAgentReason = (context: Context, name: string) =>
  context.settings.agents?.some((agent) => agent.id === name && agent.mode === "primary")
    ? `OpenCode uses a primary agent named ${name}, so it does not run this definition as a subagent.`
    : null;

/** The agents that OpenCode 2.2.5 defines itself, in `packages/core/src/plugin/agent.ts`. */
const BUILT_IN_AGENTS = new Set(["build", "general", "explore", "compaction", "title", "summary"]);

export const catalogAgentRecords = (
  context: Context,
  fileRecords: ReadonlyArray<AgentAssetRecord>,
): AgentAssetRecord[] => {
  const held = new Set(
    fileRecords.filter((record) => record.kind === "subagent").map((record) => record.name),
  );
  return (context.settings.agents ?? [])
    .filter((agent) => agent.mode !== "primary" && !agent.hidden && !held.has(agent.id))
    .map((agent) =>
      apiRecord({
        runtimeKind: "opencode",
        kind: "subagent",
        name: agent.id,
        description: agent.description,
        enabled: true,
        source: BUILT_IN_AGENTS.has(agent.id) ? "bundled" : "other",
        sourceLabel: "OpenCode",
        path: null,
        level: null,
        stateReason: BUILT_IN_AGENTS.has(agent.id)
          ? null
          : "OpenCode defines this agent outside the folders and config files that OpenDucktor edits.",
        toggleReason: NO_RUNTIME_TOGGLE,
      }),
    );
};
