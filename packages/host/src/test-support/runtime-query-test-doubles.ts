import { Effect } from "effect";
import type {
  AgentRuntimeQueryAdapterPort,
  NativeAgentRuntimeQueries,
} from "../ports/agent-runtime-query-port";

export const unexpectedRuntimeQueries = {
  resolveSessionParent: () => Effect.die(new Error("Unexpected query: resolveSessionParent")),
  loadRuntimeCatalog: () => Effect.die(new Error("Unexpected query: loadRuntimeCatalog")),
  searchFiles: () => Effect.die(new Error("Unexpected query: searchFiles")),
  loadSessionHistory: () => Effect.die(new Error("Unexpected query: loadSessionHistory")),
  loadSessionTodos: () => Effect.die(new Error("Unexpected query: loadSessionTodos")),
  loadSessionDiff: () => Effect.die(new Error("Unexpected query: loadSessionDiff")),
  loadFileStatus: () => Effect.die(new Error("Unexpected query: loadFileStatus")),
  loadSessionMcpServers: () => Effect.die(new Error("Unexpected query: loadSessionMcpServers")),
  createUsageLimitStopReader: () => () =>
    Effect.die(new Error("Unexpected query: readLatestUsageLimitStop")),
  readUsageLimitRecovery: () => Effect.die(new Error("Unexpected query: readUsageLimitRecovery")),
} satisfies AgentRuntimeQueryAdapterPort;

const unexpectedNativeQuery = (name: string) => async (): Promise<never> => {
  throw new Error(`Unexpected query: ${name}`);
};

export const unexpectedNativeRuntimeQueries = {
  resolveSessionParent: unexpectedNativeQuery("resolveSessionParent"),
  loadRuntimeCatalog: unexpectedNativeQuery("loadRuntimeCatalog"),
  searchFiles: unexpectedNativeQuery("searchFiles"),
  loadSessionHistory: unexpectedNativeQuery("loadSessionHistory"),
  loadSessionTodos: unexpectedNativeQuery("loadSessionTodos"),
  loadSessionDiff: unexpectedNativeQuery("loadSessionDiff"),
  loadFileStatus: unexpectedNativeQuery("loadFileStatus"),
  loadSessionMcpServers: unexpectedNativeQuery("loadSessionMcpServers"),
} satisfies NativeAgentRuntimeQueries & import("@openducktor/core").AgentSessionQueryParentPort;
