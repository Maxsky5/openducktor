import {
  AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS,
  type AgentRuntimePreviewModelsInput,
  type AgentTextGenerationInput,
  type ClaudeToolCatalogInput,
  type RunnerId,
} from "@openducktor/contracts";
import type {
  LoadAgentRuntimeCatalogInput,
  LoadAgentFileStatusInput,
  LoadAgentSessionDiffInput,
  LoadAgentSessionHistoryInput,
  LoadAgentSessionHistoryPageInput,
  LoadAgentSessionTodosInput,
  LoadAgentSessionToolPartInput,
  SearchAgentFilesInput,
  SessionRef,
} from "@openducktor/core";
import type { HostCommandInvoke } from "./invoke-utils";

export class HostAgentRuntimeQueryClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  agentRuntimeClaudeToolCatalog({
    runnerId,
    ...input
  }: ClaudeToolCatalogInput & { runnerId: RunnerId }) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.claudeToolCatalog;
    return this.invokeFn(contract.command, { runnerId, input: contract.inputSchema.parse(input) });
  }

  /** One model answer with no tools and no saved session. */
  agentRuntimeGenerateText(input: AgentTextGenerationInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.generateText;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentRuntimePreviewModels(input: AgentRuntimePreviewModelsInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.previewModels;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentRuntimeLoadCatalog(input: LoadAgentRuntimeCatalogInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadCatalog;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentRuntimeSearchFiles(input: SearchAgentFilesInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.searchFiles;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentRuntimeLoadSessionHistory(input: LoadAgentSessionHistoryInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistory;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  /** The host must serve `REMOTE_HISTORY_SUBAGENTS_CAPABILITY`. A local host always does. */
  agentRuntimeLoadSessionSubagentHistory(input: LoadAgentSessionHistoryInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistory;
    const parsed = contract.inputSchema.parse({ ...input, content: "subagents" });
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentRuntimeLoadSessionHistoryPage(input: LoadAgentSessionHistoryPageInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistoryPage;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentRuntimeLoadSessionTodos(input: LoadAgentSessionTodosInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionTodos;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentRuntimeLoadSessionToolPart(input: LoadAgentSessionToolPartInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionToolPart;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentRuntimeLoadSessionDiff(input: LoadAgentSessionDiffInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionDiff;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentRuntimeFileStatus(input: LoadAgentFileStatusInput) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.fileStatus;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }

  agentRuntimeLoadSessionMcpServers(input: SessionRef) {
    const contract = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionMcpServers;
    const parsed = contract.inputSchema.parse(input);
    return this.invokeFn(contract.command, { runnerId: parsed.runnerId, input: parsed });
  }
}
