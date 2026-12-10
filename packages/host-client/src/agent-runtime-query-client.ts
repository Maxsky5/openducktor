import {
  AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS,
  type AgentRuntimePreviewModelsInput,
  type AgentTextGenerationInput,
  type ClaudeToolCatalogInput,
} from "@openducktor/contracts";
import type {
  LoadAgentRuntimeCatalogInput,
  LoadAgentFileStatusInput,
  LoadAgentSessionDiffInput,
  LoadAgentSessionHistoryInput,
  LoadAgentSessionTodosInput,
  LoadAgentSessionToolPartInput,
  SearchAgentFilesInput,
  SessionRef,
} from "@openducktor/core";
import type { HostCommandInvoke } from "./invoke-utils";

export class HostAgentRuntimeQueryClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  agentRuntimeClaudeToolCatalog(input: ClaudeToolCatalogInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.claudeToolCatalog;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  /** One model answer with no tools and no saved session. */
  agentRuntimeGenerateText(input: AgentTextGenerationInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.generateText;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  agentRuntimePreviewModels(input: AgentRuntimePreviewModelsInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.previewModels;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  agentRuntimeLoadCatalog(input: LoadAgentRuntimeCatalogInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadCatalog;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  agentRuntimeSearchFiles(input: SearchAgentFilesInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.searchFiles;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  agentRuntimeLoadSessionHistory(input: LoadAgentSessionHistoryInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistory;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  agentRuntimeLoadSessionTodos(input: LoadAgentSessionTodosInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionTodos;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  agentRuntimeLoadSessionToolPart(input: LoadAgentSessionToolPartInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionToolPart;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  agentRuntimeLoadSessionDiff(input: LoadAgentSessionDiffInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionDiff;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  agentRuntimeFileStatus(input: LoadAgentFileStatusInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.fileStatus;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }

  agentRuntimeLoadSessionMcpServers(input: SessionRef) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionMcpServers;
    return this.invokeFn(contract.command, { input: contract.inputSchema.parse(input) });
  }
}
