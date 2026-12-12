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
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentAssetsMcpConnections(input: AgentAssetMcpConnectionsInput) {
    const contract = AGENT_ASSET_COMMAND_CONTRACTS.mcpConnections;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  sessionMcpOptions(input: SessionMcpOptionsInput) {
    const contract = SESSION_MCP_COMMAND_CONTRACTS.options;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentAssetSave(input: AgentAssetSaveInput) {
    const contract = AGENT_ASSET_COMMAND_CONTRACTS.save;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentAssetDelete(input: AgentAssetDeleteInput) {
    const contract = AGENT_ASSET_COMMAND_CONTRACTS.delete;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentAssetSetEnabled(input: AgentAssetSetEnabledInput) {
    const contract = AGENT_ASSET_COMMAND_CONTRACTS.setEnabled;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentAssetMcpSignIn(input: AgentAssetMcpSignInInput) {
    const contract = AGENT_ASSET_COMMAND_CONTRACTS.mcpSignIn;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentAssetMcpSignInResult(input: AgentAssetMcpSignInResultInput) {
    const contract = AGENT_ASSET_COMMAND_CONTRACTS.mcpSignInResult;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }
}
