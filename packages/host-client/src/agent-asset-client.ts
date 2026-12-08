import {
  AGENT_ASSET_COMMAND_CONTRACTS,
  SESSION_MCP_COMMAND_CONTRACTS,
  type AgentAssetDeleteInput,
  type AgentAssetMcpConnectionsInput,
  type AgentAssetMcpSignInInput,
  type AgentAssetMcpSignInResultInput,
  type AgentAssetRuntimeInput,
  type AgentAssetSaveInput,
  type AgentAssetSetEnabledInput,
  type SessionMcpOptionsInput,
} from "@openducktor/contracts";
import type { HostCommandInvoke } from "./invoke-utils";

export class HostAgentAssetClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  agentAssetsList(input: AgentAssetRuntimeInput) {
    const contract = AGENT_ASSET_COMMAND_CONTRACTS.list;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  agentAssetsMcpConnections(input: AgentAssetMcpConnectionsInput) {
    const contract = AGENT_ASSET_COMMAND_CONTRACTS.mcpConnections;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  sessionMcpOptions(input: SessionMcpOptionsInput) {
    const contract = SESSION_MCP_COMMAND_CONTRACTS.options;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  agentAssetSave(input: AgentAssetSaveInput) {
    const contract = AGENT_ASSET_COMMAND_CONTRACTS.save;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  agentAssetDelete(input: AgentAssetDeleteInput) {
    const contract = AGENT_ASSET_COMMAND_CONTRACTS.delete;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  agentAssetSetEnabled(input: AgentAssetSetEnabledInput) {
    const contract = AGENT_ASSET_COMMAND_CONTRACTS.setEnabled;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  agentAssetMcpSignIn(input: AgentAssetMcpSignInInput) {
    const contract = AGENT_ASSET_COMMAND_CONTRACTS.mcpSignIn;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  agentAssetMcpSignInResult(input: AgentAssetMcpSignInResultInput) {
    const contract = AGENT_ASSET_COMMAND_CONTRACTS.mcpSignInResult;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }
}
