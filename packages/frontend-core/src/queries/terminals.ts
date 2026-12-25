import {
  decodeTerminalListSummary,
  type RunnerId,
  type TerminalListFilter,
  type TerminalListResponse,
  type TerminalSummary,
} from "@openducktor/contracts";
import {
  type QueryClient,
  type QueryKey,
  queryOptions,
  replaceEqualDeep,
} from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";
import { DIALOG_READ_FRESH_MS } from "./early-dialog-read";
import { skippedQueryOptions } from "./skipped-query";
import type { TerminalTransportController } from "../terminals/terminal-transport-controller";

type TerminalQueryInput = {
  workspaceId: string;
  taskId: string;
};

/**
 * Each list key starts with its owner and ends with its runner. Terminal IDs are local to a runner,
 * so the lists of two runners never share an entry. An owner key matches the lists of every runner.
 */
export const terminalQueryKeys = {
  all: ["terminals"] as const,
  skipped: ["terminals", "skipped"] as const,
  task: ({ workspaceId, taskId }: TerminalQueryInput) =>
    [...terminalQueryKeys.all, "task", workspaceId, taskId] as const,
  workspaceSession: ({ workspaceId, sessionId }: { workspaceId: string; sessionId: string }) =>
    [...terminalQueryKeys.all, "workspace_session", workspaceId, sessionId] as const,
  /** The terminal lists of one owner on every runner. */
  owner: (filter: TerminalListFilter) => {
    if (filter.kind === "task") return terminalQueryKeys.task(filter);
    if (filter.kind === "workspace_session") return terminalQueryKeys.workspaceSession(filter);
    return [...terminalQueryKeys.all, filter.kind] as const;
  },
  /** The terminal list of one owner on one runner. */
  list: (runnerId: RunnerId, filter: TerminalListFilter) =>
    [...terminalQueryKeys.owner(filter), runnerId] as const,
};

export const terminalListByFilterQueryOptions = ({
  runnerId,
  filter,
  enabled = true,
  staleTime = 0,
}: {
  /** The runner of the terminals: the task or session runner. */
  runnerId: RunnerId | null;
  filter: TerminalListFilter | null;
  enabled?: boolean;
  staleTime?: number;
}) =>
  runnerId === null || filter === null
    ? skippedQueryOptions<TerminalListResponse, QueryKey>({
        queryKey: terminalQueryKeys.skipped,
        staleTime: 0,
      })
    : queryOptions<TerminalListResponse, Error, TerminalListResponse, QueryKey>({
        queryKey: terminalQueryKeys.list(runnerId, filter),
        queryFn: ({ client }) => connectionHost(client).terminalList({ runnerId, filter }),
        enabled,
        retry: false,
        staleTime,
        // A list read that started before a newer read of the same host cannot replace it.
        structuralSharing: (previous, incoming) => {
          // SAFETY: terminal list keys hold only TerminalListResponse values.
          const current = previous as TerminalListResponse | undefined;
          // SAFETY: the terminal list query returns a TerminalListResponse.
          const next = incoming as TerminalListResponse;
          if (current?.hostInstanceId === next.hostInstanceId && next.revision < current.revision)
            return current;
          return replaceEqualDeep(previous, incoming);
        },
      });

/** The terminals of a task that a confirmation stops. Without a task, it skips the read. */
export const taskTerminalImpactQueryOptions = ({
  runnerId,
  workspaceId,
  taskId,
  enabled = true,
}: {
  runnerId: RunnerId | null;
  workspaceId: string;
  taskId: string | null;
  enabled?: boolean;
}) =>
  terminalListByFilterQueryOptions({
    runnerId,
    filter: taskId === null ? null : { kind: "task", workspaceId, taskId },
    enabled,
    staleTime: DIALOG_READ_FRESH_MS,
  });

/**
 * Refreshes the terminal lists of one owner on every runner. Call it after a host command that can
 * open terminals, such as a worktree creation that runs actions.
 */
export const invalidateTerminalList = (
  queryClient: QueryClient,
  filter: TerminalListFilter,
): Promise<void> => queryClient.invalidateQueries({ queryKey: terminalQueryKeys.owner(filter) });

const updateTerminalList = (
  queryClient: QueryClient,
  runnerId: RunnerId,
  filter: TerminalListFilter,
  update: (list: TerminalListResponse | undefined) => TerminalListResponse | undefined,
): void => {
  const queryKey = terminalQueryKeys.list(runnerId, filter);
  // Cancellation reverts an older read synchronously, before the live update enters the cache.
  void queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData<TerminalListResponse>(queryKey, update);
};

const upsertSummary = (
  list: TerminalListResponse,
  summary: TerminalSummary,
): TerminalListResponse => ({
  ...list,
  terminals: list.terminals.some((known) => known.terminalId === summary.terminalId)
    ? list.terminals.map((known) => (known.terminalId === summary.terminalId ? summary : known))
    : [...list.terminals, summary],
});

const cacheTerminalSummary = (
  queryClient: QueryClient,
  runnerId: RunnerId,
  filter: TerminalListFilter,
  summary: TerminalSummary,
  revision: number,
): void =>
  updateTerminalList(queryClient, runnerId, filter, (list) =>
    list && revision > list.revision ? { ...upsertSummary(list, summary), revision } : list,
  );

export const cacheTerminalList = (
  queryClient: QueryClient,
  runnerId: RunnerId,
  filter: TerminalListFilter,
  list: TerminalListResponse,
): void => updateTerminalList(queryClient, runnerId, filter, () => list);

const cacheClosedTerminal = (
  queryClient: QueryClient,
  runnerId: RunnerId,
  filter: TerminalListFilter,
  terminalId: string,
  revision: number,
): void =>
  updateTerminalList(queryClient, runnerId, filter, (list) =>
    list && revision > list.revision
      ? {
          ...list,
          revision,
          terminals: list.terminals.filter((summary) => summary.terminalId !== terminalId),
        }
      : list,
  );

/** Keep an observed list current without attaching to terminal output or refetching it. */
export const watchTerminalList = (
  queryClient: QueryClient,
  controller: Pick<TerminalTransportController, "subscribeList">,
  runnerId: RunnerId,
  filter: TerminalListFilter,
  onRemoved: (terminalId: string) => void,
): (() => void) => {
  let snapshot: TerminalListResponse | null = null;
  return controller.subscribeList(runnerId, filter, (message, payload) => {
    if (message.type === "list_snapshot_start") {
      snapshot = {
        hostInstanceId: message.hostInstanceId,
        revision: message.revision,
        terminals: [],
      };
    } else if (message.type === "list_snapshot_end") {
      if (snapshot === null) throw new Error("Terminal list snapshot ended before it started.");
      const complete = snapshot;
      snapshot = null;
      updateTerminalList(queryClient, runnerId, filter, () => complete);
    } else if (message.type === "list_updated") {
      const summary = decodeTerminalListSummary(payload);
      if (snapshot !== null) snapshot = upsertSummary(snapshot, summary);
      else cacheTerminalSummary(queryClient, runnerId, filter, summary, message.revision);
    } else {
      if (snapshot !== null)
        snapshot = {
          ...snapshot,
          terminals: snapshot.terminals.filter(
            (summary) => summary.terminalId !== message.terminalId,
          ),
        };
      else cacheClosedTerminal(queryClient, runnerId, filter, message.terminalId, message.revision);
      onRemoved(message.terminalId);
    }
  });
};
