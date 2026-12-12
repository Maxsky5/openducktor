import type {
  AgentSessionRef,
  AgentSessionTodoItem,
  LoadAgentSessionTodosInput,
  SessionRef,
} from "@openducktor/core";
import type { RuntimeKind } from "@openducktor/contracts";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { queryOptions } from "@tanstack/react-query";
import { normalizeWorkingDirectory } from "../lib/working-directory";
import { SKIPPED_QUERY_KEY_SEGMENT, skippedQueryOptions } from "./skipped-query";

const SESSION_TODOS_STALE_TIME_MS = 30_000;

export const agentSessionTodosQueryKeys = {
  all: ["agent-session-todos"] as const,
  skipped: ["agent-session-todos", SKIPPED_QUERY_KEY_SEGMENT] as const,
  identity: ({
    runnerId,
    workspaceId,
    runtimeKind,
    workingDirectory,
    externalSessionId,
  }: SessionRef) =>
    [
      ...agentSessionTodosQueryKeys.all,
      runnerId,
      workspaceId,
      runtimeKind,
      normalizeWorkingDirectory(workingDirectory),
      externalSessionId,
    ] as const,
  todos: (session: AgentSessionRef) =>
    [
      ...agentSessionTodosQueryKeys.identity(session),
      session.sessionScope?.kind ?? null,
      session.sessionScope?.kind === "workflow" ? session.sessionScope.taskId : null,
      session.sessionScope?.kind === "workflow" ? session.sessionScope.role : null,
    ] as const,
  /** True for a todos key of this runtime kind in any workspace or directory. */
  matchesRuntimeKind: (key: QueryKey, runtimeKind: RuntimeKind): boolean =>
    key[0] === agentSessionTodosQueryKeys.all[0] && key[3] === runtimeKind,
};

export const sessionTodosQueryOptions = (
  session: LoadAgentSessionTodosInput,
  readSessionTodos: (session: LoadAgentSessionTodosInput) => Promise<AgentSessionTodoItem[]>,
) =>
  queryOptions<AgentSessionTodoItem[], Error, AgentSessionTodoItem[], QueryKey>({
    queryKey: agentSessionTodosQueryKeys.todos(session),
    queryFn: (): Promise<AgentSessionTodoItem[]> => readSessionTodos(session),
    staleTime: SESSION_TODOS_STALE_TIME_MS,
  });

export const skippedSessionTodosQueryOptions = () =>
  skippedQueryOptions<AgentSessionTodoItem[]>({
    queryKey: agentSessionTodosQueryKeys.skipped,
    staleTime: SESSION_TODOS_STALE_TIME_MS,
  });

export type SessionTodosUpdater = (current: AgentSessionTodoItem[]) => AgentSessionTodoItem[];

export const updateSessionTodosQueryData = (
  queryClient: QueryClient,
  session: SessionRef,
  updater: SessionTodosUpdater,
): void => {
  // Cancellation is synchronous; the promise only waits for settled request handlers.
  void queryClient.cancelQueries({ queryKey: agentSessionTodosQueryKeys.identity(session) });
  const unscopedQueryKey = agentSessionTodosQueryKeys.todos(session);
  const hasUnscopedQuery = queryClient.getQueryState(unscopedQueryKey) !== undefined;
  queryClient.setQueriesData<AgentSessionTodoItem[]>(
    { queryKey: agentSessionTodosQueryKeys.identity(session) },
    (current) => updater(current ?? []),
  );
  if (!hasUnscopedQuery) {
    queryClient.setQueryData(unscopedQueryKey, updater([]));
  }
};
