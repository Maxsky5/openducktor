import type {
  AgentAssetDefinition,
  AgentAssetNativeFields,
  RuntimeKind,
} from "@openducktor/contracts";
import type {
  AgentAssetCreatable,
  AgentAssetRuntimeSnapshot,
} from "../agent-assets/agent-asset-rows";

/** A runtime that reads no native field outside the common fields. */
export const NO_NATIVE_FIELDS: AgentAssetNativeFields = { skill: [], subagent: [], mcp_server: [] };

/** An active and editable user definition that Claude reads. */
export const createAgentAssetDefinitionFixture = (
  overrides: Partial<AgentAssetDefinition> = {},
): AgentAssetDefinition => ({
  id: "review",
  kind: "skill",
  name: "review",
  description: null,
  level: "user",
  source: "user",
  sourceLabel: null,
  path: null,
  readers: ["claude"],
  gitTracked: false,
  active: true,
  enabled: true,
  stateReason: null,
  actions: { edit: true, delete: true, toggle: true, toggleReason: null },
  revision: "r1",
  content: null,
  ...overrides,
});

export const createLoadedAssetSnapshotFixture = (
  runtimeKind: RuntimeKind,
  definitions: AgentAssetDefinition[],
  creatable: AgentAssetCreatable[] = [],
): AgentAssetRuntimeSnapshot => ({
  runtimeKind,
  assets: { status: "loaded", definitions, nativeFields: NO_NATIVE_FIELDS, creatable },
  connections: [],
  connectionsError: null,
});
