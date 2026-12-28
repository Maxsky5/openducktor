import type { AgentSessionHistoryMessage, AgentSessionRecord } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { AgentRuntimeQueryPort } from "./agent-runtime-query-port";
import type { RuntimeQueryError } from "./runtime-query-error";

/** A session that a task records, with the fields that name the session and its owner. */
type TaskSessionRecord = Pick<
  AgentSessionRecord,
  "externalSessionId" | "runtimeKind" | "workingDirectory" | "role" | "runtimeProfileId"
>;

/** The server data that the runner checks before it reads a session. */
export type RuntimeQuerySessionAccess =
  /** A read outside a task. The session must only match the requested directory. */
  | { readonly kind: "direct" }
  /**
   * A read of a task session. `acceptedHandoff` is true when the server accepted a handoff to the
   * session. `records` are the sessions of the task.
   */
  | {
      readonly kind: "task";
      readonly acceptedHandoff: boolean;
      readonly records: readonly TaskSessionRecord[];
    }
  /** A read of the session of a staged handoff, which the server checks instead of a task. */
  | { readonly kind: "staged_handoff"; readonly member: boolean };

/** The history of a runtime, and whether the runtime history shows when each turn ended. */
type RuntimeQueryHistory = {
  readonly history: AgentSessionHistoryMessage[];
  readonly exposesCompletionState: boolean;
};

type QueryMethod = keyof AgentRuntimeQueryPort;
type QueryInput<Method extends QueryMethod> = Parameters<AgentRuntimeQueryPort[Method]>[0];

type Read<Method extends QueryMethod> = (
  input: QueryInput<Method>,
) => ReturnType<AgentRuntimeQueryPort[Method]>;

/**
 * The reads of the runtime adapters of a runner. Each read takes the worktree read gate of its
 * directory, checks the directory, resolves the runtime adapter, checks the session, runs the
 * read, and checks the runtime again, in one runner operation.
 */
export type RuntimeQueryReadPort = {
  readonly loadRuntimeCatalog: Read<"loadRuntimeCatalog">;
  readonly searchFiles: Read<"searchFiles">;
  /**
   * The runtime history, or only the message `messageId` of it. A read for a staged handoff has no
   * live denials.
   */
  readonly loadSessionHistory: (
    input: QueryInput<"loadSessionHistory">,
    access: RuntimeQuerySessionAccess,
    messageId?: string,
  ) => Effect.Effect<RuntimeQueryHistory, RuntimeQueryError>;
  readonly loadSessionTodos: (
    input: QueryInput<"loadSessionTodos">,
    access: RuntimeQuerySessionAccess,
  ) => ReturnType<AgentRuntimeQueryPort["loadSessionTodos"]>;
  readonly loadSessionMcpServers: Read<"loadSessionMcpServers">;
  readonly loadSessionDiff: Read<"loadSessionDiff">;
  readonly loadFileStatus: Read<"loadFileStatus">;
};
