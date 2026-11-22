import type { AgentAssetNativeFields } from "@openducktor/contracts";

/** A runtime that reads no native field outside the common fields. */
export const NO_NATIVE_FIELDS: AgentAssetNativeFields = { skill: [], subagent: [], mcp_server: [] };
