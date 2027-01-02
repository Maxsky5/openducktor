import { runnerCandidates, runnersForDisplay } from "@openducktor/core";
import {
  REMOTE_SUBAGENTS_CAPABILITY,
  REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY,
  RUNNER_SESSION_DRAFT_TOOLS_CAPABILITY,
  RUNNER_SUBAGENTS_CAPABILITY,
  type RunnersListResult,
  type RunnerSummary,
  type RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { type QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { connectionOf, connectionHost } from "../connection/client-connection";
import { useHostCapability } from "../connection/use-host-capability";
import { useClientConnection } from "../connection/client-connection-react";
import { newerRunnerList } from "../connection/runner-changes";
import { runnerQueryKeys } from "./runner-keys";
import {
  RunnerPreferenceError,
  runnerBlockReason,
  runnerCaption,
  runnerUnavailable,
  type RunnerScope,
  type TaskPlacement,
} from "../connection/runner-selection";

export { runnerQueryKeys };
export const runnersListQueryOptions = () =>
  queryOptions({
    queryKey: runnerQueryKeys.list,
    queryFn: ({ client }): Promise<RunnersListResult> => connectionOf(client).runnerChanges.list(),
    staleTime: Infinity,
    gcTime: Infinity,
    structuralSharing: (previous, next) =>
      // SAFETY: The runners key holds only validated lists from the host query and change events.
      newerRunnerList(previous as RunnersListResult | undefined, next as RunnersListResult),
  });
export const runnerTokensQueryOptions = () =>
  queryOptions({
    queryKey: runnerQueryKeys.tokens,
    queryFn: ({ client }) => connectionHost(client).runnerTokenList(),
    staleTime: 0,
  });
export const useRunners = () =>
  useQuery({ ...runnersListQueryOptions(), select: runnersForDisplay });

/** The host serves subagent records. A live launch also needs support on its own runner. */
export function useRunnerSubagents(runnerId: string | null | undefined) {
  const available = useHostCapability(REMOTE_SUBAGENTS_CAPABILITY);
  const { data } = useRunners();
  const runner = data?.runners.find((row) => row.runnerId === runnerId);
  return available && !!runner?.capabilities.includes(RUNNER_SUBAGENTS_CAPABILITY);
}

/** The runner runs terminals and web pages for a draft. An offline runner keeps the panels shown. */
export function useRunnerDraftTools(runnerId: string | null | undefined) {
  const available = useHostCapability(REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY);
  const runner = useRunners().data?.runners.find((row) => row.runnerId === runnerId);
  return (
    available &&
    (runner?.status !== "online" ||
      runner.capabilities.includes(RUNNER_SESSION_DRAFT_TOOLS_CAPABILITY))
  );
}

// Work on the only machine in use needs no machine name.
const isOnlyRunner = (runners: readonly RunnerSummary[], runnerId: string | null) =>
  runnerCandidates(runners).every((runner) => runner.runnerId === runnerId);

function pendingStartReason(
  task: TaskPlacement | null | undefined,
  runner: RunnerSummary | undefined,
) {
  if (!task?.pendingRunnerId) return null;
  if (!task.startUnconfirmed) return "This task is starting. Please wait.";
  const action = runner?.kind === "embedded" ? "Restart the host" : "Reconnect the runner";
  return `The previous start is unconfirmed. ${action} to check the task worktree.`;
}

export function useRunnerIdentity(
  runnerId: string | null | undefined,
  task?: TaskPlacement | null,
) {
  const { data, error } = useRunners();
  if (!runnerId || (!data && !error)) return;
  const runner = data?.runners.find((row) => row.runnerId === runnerId);
  if (error || !runner) {
    const label = `${runner?.displayName ?? "Runner"} unavailable`;
    return {
      status: undefined,
      label,
      shortLabel: label,
      problem: error?.message ?? "Check the connection under Runners.",
    };
  }
  const only = runner.status === "online" && isOnlyRunner(data.runners, runnerId);
  return runnerIdentity(runner, only, task);
}

function runnerIdentity(runner: RunnerSummary, only: boolean, task?: TaskPlacement | null) {
  const name = runner.displayName;
  if (task?.pendingRunnerId && runner.status === "online") {
    if (!task.startUnconfirmed) return;
    const label = only ? "Start unconfirmed" : `Start unconfirmed on ${name}`;
    const problem = pendingStartReason(task, runner);
    return { status: runner.status, label, shortLabel: label, problem };
  }
  if (only) return;
  if (task?.pendingRunnerId && runner.status === "offline") {
    const label = `Start pending on ${name}`;
    const problem = `${label}. Reconnect to check the result.`;
    return { status: runner.status, label, shortLabel: label, problem };
  }
  const problem = runnerUnavailable(runner);
  const label = problem ? runnerCaption(runner) : name;
  // For a view whose icon already shows that the runner is offline.
  const shortLabel = runner.status === "offline" ? name : label;
  return { status: runner.status, label, shortLabel, problem };
}

/** The name of a runner in a text. The only runner in use needs no name. */
export const useRunnerName = (runner: Pick<RunnerSummary, "runnerId" | "displayName">) =>
  useRunnerIdentity(runner.runnerId) && runner.displayName;

/** Gives the name of the runner of a task, without its state. The only runner needs no name. */
export function useTaskRunnerNames() {
  const runners = useRunners().data?.runners;
  return useCallback(
    (task: TaskPlacement) => {
      const runnerId = task.runnerId ?? task.pendingRunnerId;
      if (!runnerId || !runners || isOnlyRunner(runners, runnerId)) return undefined;
      return runners.find((runner) => runner.runnerId === runnerId)?.displayName;
    },
    [runners],
  );
}

export type RunnerIdentity = NonNullable<ReturnType<typeof useRunnerIdentity>>;

export type RunnerChoice = ReturnType<typeof useRunnerSelection>;

/** What a view shows in place of the content that its runner cannot give. */
export function runnerNotice(
  { runner, reason }: RunnerChoice,
  { title, offline }: { title: string; offline: string },
) {
  return runner?.status === "offline" && reason === runnerUnavailable(runner)
    ? { title: `${runner.displayName} is offline`, message: offline }
    : { title, message: reason };
}

export const runnerHistoryNotice = (choice: RunnerChoice) =>
  runnerNotice(choice, {
    title: "Session history unavailable",
    offline: "Reconnect the runner to load the session history.",
  });

export const canSelectRunner = ({ locked, runnerId, options }: RunnerChoice) =>
  !locked && options.some((option) => option.runnerId !== runnerId);

/** The runner that the user sees but cannot change: the only one of the workspace, or that of the task. */
export const fixedRunner = (choice: RunnerChoice | undefined) =>
  choice?.showRunner && !canSelectRunner(choice) ? choice.runner : undefined;

export const useRunnerSelection = (
  workspace?: RunnerScope | null,
  task?: TaskPlacement | null,
  explicit?: string | null,
) => {
  const { runnerSelection } = useClientConnection();
  const { data, error, isPending } = useRunners();
  const readChoice = () => {
    try {
      return runnerSelection.chosen(data, workspace, task, explicit);
    } catch (cause) {
      if (!(cause instanceof RunnerPreferenceError)) throw cause;
      return undefined;
    }
  };
  const selection = useSyncExternalStore(runnerSelection.subscribe, readChoice, readChoice);
  const preferenceError = selection === undefined ? RunnerPreferenceError.description : undefined;
  const runnerId = selection ?? null;
  const workspaceId = workspace?.workspaceId ?? null;
  const select = useCallback(
    (id: string | null) => runnerSelection.select(workspaceId, id),
    [runnerSelection, workspaceId],
  );
  const runner = data?.runners.find((row) => row.runnerId === runnerId);
  const reason =
    preferenceError ??
    error?.message ??
    runnerBlockReason(data, runnerId, workspace) ??
    pendingStartReason(task, runner);
  const locked = Boolean(task?.runnerId || task?.pendingRunnerId);
  // The runner works on the first start of the task, so its chat and tools stay on screen.
  const isStarting =
    Boolean(task?.pendingRunnerId) && !task?.startUnconfirmed && runner?.status === "online";
  const checkouts = workspace?.checkouts;
  useEffect(() => {
    if (data && runnerId && !locked && !explicit) runnerSelection.keep(data, workspaceId, runnerId);
  }, [data, runnerId, locked, explicit, runnerSelection, workspaceId]);
  return useMemo(
    () => ({
      runnerId,
      runner,
      list: data,
      select,
      reason,
      ready: reason === null,
      isStarting,
      showRunner: !isPending && (reason !== null || !isOnlyRunner(data?.runners ?? [], runnerId)),
      isPending,
      locked,
      options:
        data?.runners.filter(
          (row) => !checkouts || checkouts.some((entry) => entry.runnerId === row.runnerId),
        ) ?? [],
    }),
    [runnerId, runner, data, select, reason, isStarting, isPending, locked, checkouts],
  );
};

export const requireSelectedRunner = async (
  client: QueryClient,
  workspace?: RunnerScope,
  task?: TaskPlacement,
  explicit?: string,
) => {
  const data = runnersForDisplay(await client.ensureQueryData(runnersListQueryOptions()));
  const id = connectionOf(client).runnerSelection.chosen(data, workspace, task, explicit);
  const reason = runnerBlockReason(data, id, workspace);
  if (!id || reason) throw new Error(reason ?? "Select a runner.");
  return id;
};

export const rememberManualLaunch = (client: QueryClient, target: RunnerWorkspaceRef) => {
  const data = client.getQueryData<RunnersListResult>(runnerQueryKeys.list);
  connectionOf(client).runnerSelection.launched(data?.serverId, target);
};
