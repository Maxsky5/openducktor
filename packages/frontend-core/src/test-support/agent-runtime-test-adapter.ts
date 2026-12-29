import type {
  AgentRuntimeSessionControlPort,
  AgentSessionHistoryPort,
  AgentEvent,
  PolicyBoundSessionRef,
} from "@openducktor/core";
/** UI tests stub ports without constructing a native protocol adapter. */
export class AgentRuntimeTestAdapter {
  async sendUserMessage(
    _input: Parameters<AgentRuntimeSessionControlPort["sendUserMessage"]>[0],
  ): ReturnType<AgentRuntimeSessionControlPort["sendUserMessage"]> {
    throw new Error("Unexpected sendUserMessage");
  }
  async updateSessionModel(
    _input: Parameters<AgentRuntimeSessionControlPort["updateSessionModel"]>[0],
  ): ReturnType<AgentRuntimeSessionControlPort["updateSessionModel"]> {
    throw new Error("Unexpected updateSessionModel");
  }
  async stopSession(
    _input: Parameters<AgentRuntimeSessionControlPort["stopSession"]>[0],
  ): ReturnType<AgentRuntimeSessionControlPort["stopSession"]> {
    throw new Error("Unexpected stopSession");
  }
  async loadSessionHistory(
    _input: Parameters<AgentSessionHistoryPort["loadSessionHistory"]>[0],
  ): ReturnType<AgentSessionHistoryPort["loadSessionHistory"]> {
    return [];
  }
  async loadSessionTodos(
    _input: Parameters<AgentSessionHistoryPort["loadSessionTodos"]>[0],
  ): ReturnType<AgentSessionHistoryPort["loadSessionTodos"]> {
    return [];
  }
  async subscribeEvents(
    _ref: PolicyBoundSessionRef,
    _listener: (event: AgentEvent) => void,
  ): Promise<() => void> {
    return () => {};
  }
}
