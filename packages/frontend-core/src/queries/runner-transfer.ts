import { namingSessions } from "../workspace-sessions/workspace-session-archive-plan";
import { HostInvokeError } from "@openducktor/host-client";
import { useAgentModelFavorites } from "../sessions/model-selection/use-agent-model-favorites";
import { modelEffortLabel } from "../sessions/model-selection/model-selection-options";
import { useSpeedControl } from "../sessions/model-selection/use-speed-control";
import { runnerStatusLabel } from "../connection/runner-selection";
import { agentModelName } from "../lib/agent-model-presentation";
import {
  type AgentModelCatalog,
  findCatalogModel,
  runnerCandidates,
  STANDARD_SPEED,
} from "@openducktor/core";
import type {
  ModelPickerRuntime,
  ModelPickerValue,
} from "../sessions/model-selection/model-picker-model";
import {
  RUNNER_TRANSFER_CAPABILITY,
  transferOwnerOf,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RunnersListResult,
  type TransferOwner,
  type TransferFolder,
  type TransferReview,
  type TransferModel,
  type TransferMapping,
  type TransferMove,
  type TransferControlInput,
} from "@openducktor/contracts";
import {
  keepPreviousData,
  useQuery,
  useMutation,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { useStore } from "zustand";
import { useClientConnection } from "../connection/client-connection-react";
import { useHostCapability } from "../connection/use-host-capability";
import type { SessionNavigationEntry } from "../sessions/navigation/session-navigation-read-model";
import { checkoutRuntimeRef } from "../sessions/agent-orchestrator/support/session-runtime-ref";
import { hasRepository } from "../workspaces/workspace-functions";
import { workspaceAccessRef } from "../workspaces/workspace-runner";
import { runnersListQueryOptions, useRunners } from "./runners";
import { runnerQueryKeys } from "./runner-keys";
import { workspaceListQueryOptions } from "./workspace";
import { useRuntimeModelCatalogQuery } from "./use-runtime-model-catalogs";

export const transferLabel = "Move to another runner";
export function entryOwner({
  context,
  workspace: { workspaceId },
}: SessionNavigationEntry): TransferOwner | null {
  if (context.kind === "workspace" && context.session.archivedAt === null)
    return { workspaceId, kind: "workspace_session", sessionId: context.session.id };
  if (context.kind === "task" && context.task.runnerId && context.task.status !== "closed")
    return { workspaceId, kind: "task", taskId: context.task.id };
  return null;
}
const hasMoveTargets = (list: RunnersListResult) => runnerCandidates(list.runners).length > 1;

export function useTransferAction() {
  const { runnerChanges } = useClientConnection();
  const enabled = useHostCapability(RUNNER_TRANSFER_CAPABILITY);
  const { data: available } = useQuery({
    ...runnersListQueryOptions(),
    select: hasMoveTargets,
    enabled,
  });
  return enabled && available ? runnerChanges.transfers.open : null;
}

export function useTransferDialog() {
  const {
    runnerChanges: { transfers },
  } = useClientConnection();
  const dialog = useStore(transfers.store, (s) => s.dialog);
  return { ...dialog, close: transfers.close, dismiss: transfers.dismiss };
}

const same = (a: TransferOwner, b: TransferOwner) =>
  a.workspaceId === b.workspaceId &&
  (a.kind === "task"
    ? b.kind === "task" && a.taskId === b.taskId
    : b.kind === "workspace_session" && a.sessionId === b.sessionId);
const phaseLabels = {
  waiting: "Waiting for active work",
  preparing: "Preparing the worktree",
  moving: "Moving sessions",
  failed: "Move failed",
  cancelled: "Move cancelled",
  committed: "Move complete",
};
function cleanupFailed(move: TransferMove) {
  return move.cleanup.some((item) => item.problem !== null);
}

export function phaseLabel(move: TransferMove) {
  if (!move.decision && move.phase === "preparing" && !hasRepository(move))
    return "Preparing the session folder";
  if (move.decision && move.cleanup.length)
    return cleanupFailed(move) ? "Cleanup incomplete" : "Cleaning up";
  if (move.decision === "committed" && move.problem) return move.problem.subject;
  return phaseLabels[move.decision ?? move.phase];
}

export function useTransferProgress(owner: TransferOwner | null) {
  const move = useTransferAction();
  const progress = useCurrentMove(owner, !!move);
  return { move, progress };
}

function useCurrentMove(owner: TransferOwner | null, available: boolean) {
  const {
    runnerChanges: { transfers },
    host,
  } = useClientConnection();
  const workspaceId = owner?.workspaceId;
  useQuery({
    queryKey: [...runnerQueryKeys.transferBaseline, workspaceId],
    enabled: available && !!workspaceId,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      const baseline = await host.client.runnerTransfersRead(workspaceId!);
      if (!signal.aborted) transfers.apply(baseline);
      return baseline.revision;
    },
  });
  return useStore(transfers.store, (state) =>
    owner
      ? state.snapshots[owner.workspaceId]?.moves.find(
          (m) =>
            same(m, owner) ||
            (owner.kind === "workspace_session" && m.childSessionIds?.includes(owner.sessionId)),
        )
      : undefined,
  );
}

type Choice = {
  targetRunnerId?: string;
  profiles: TransferMapping[];
  replacements: { memberId: string; model: TransferModel }[];
};

type ModelRow = TransferReview["models"][number];

const DEFAULT_PROFILE = "Default profile";

/** The models of one source profile on the destination, and the profile that runs them there. */
function transferRuntime(
  { models: rows }: TransferReview,
  { kind, sourceProfileId, sourceName, usable, selectedId }: TransferReview["choices"][number],
  isEditable: (row: ModelRow) => boolean,
  destination: string,
) {
  const runtime = RUNTIME_DESCRIPTORS_BY_KIND[kind].label;
  const profileName = (id: string, name: string) =>
    id === kind && name === runtime ? DEFAULT_PROFILE : name;
  const source = profileName(sourceProfileId, sourceName);
  const options = usable.map(({ id, name }) => ({ value: id, label: profileName(id, name) }));
  const [only] = options;
  // One matching profile that the host already selected leaves nothing to choose.
  const fixed = options.length === 1 && only?.value === selectedId ? only.label : null;
  const profile = fixed ?? "Profile on " + destination;
  const own = rows.filter((row) => row.sourceProfileId === sourceProfileId);
  const names = own.flatMap((row) =>
    row.selected && !isEditable(row) ? [row.selectedModelName ?? row.selected.modelId] : [],
  );
  return {
    kind,
    runtime,
    sourceProfileId,
    models: [...new Set(names)],
    profile: source === (fixed ?? DEFAULT_PROFILE) ? profile : `${profile} · was ${source}`,
    choice: fixed ? null : { options, selectedId },
    editable: own.filter(isEditable),
  };
}
export type TransferRuntime = ReturnType<typeof transferRuntime>;

type Notice = {
  tone: "warning" | "destructive" | "info" | "success";
  title: string;
  message?: string | undefined;
};

function transferErrorTone(error: Error | null): "warning" | "destructive" {
  if (error instanceof HostInvokeError && error.failure?.kind === "runner") {
    const { kind } = error.failure.runnerFailure;
    if (kind === "runner_offline" || kind === "runner_recovering") return "warning";
  }
  return "destructive";
}

type TransferState = ReturnType<typeof useTransferReview>;

/** What happens to the source folder of a No project session after its move. */
function sourceFolderNotices(
  { activeSessions, archivedSessions }: TransferFolder,
  runner: string,
  hasSessions: boolean,
): Notice[] {
  const copies = "copies of sessions and queued attachments";
  if (activeSessions.length)
    return [
      {
        tone: "info",
        title: "The source folder stays",
        message: `${namingSessions(activeSessions, { one: "This active session uses it", many: "These active sessions use it" })} The moved session gets a copy of the files.${hasSessions ? ` ${runner} removes its ${copies}.` : ""}`,
      },
    ];
  const notices: Notice[] = [
    {
      tone: "info",
      title: "The source folder will be deleted",
      message: `After the move, ${runner} deletes the folder${hasSessions ? ` and its ${copies}` : ""}.`,
    },
  ];
  if (archivedSessions.length)
    notices.push({
      tone: "warning",
      title: "Archived sessions lose their files",
      message: `${namingSessions(archivedSessions, { one: "This archived session uses the source folder", many: "These archived sessions use the source folder" })} A restore gives an empty folder.`,
    });
  return notices;
}

function transferSummary(
  state: TransferState,
  targetId: string | undefined,
  runners: ReadonlyMap<string, RunnersListResult["runners"][number]>,
) {
  const { move, pending } = state;
  const review = pending ? undefined : state.displayReview;
  const notices: Notice[] = [];
  const tree = review?.worktree;
  const folder = review?.folder;
  const files = tree ?? folder;
  const source = pending?.sourceRunnerId ?? state.query.data?.sourceRunnerId;
  const target = pending?.targetRunnerId ?? targetId;
  const runner = (id: string) => runners.get(id)?.displayName ?? id;
  const endpoint = (id: string) => {
    const item = runners.get(id);
    return { name: runner(id), status: item?.status, statusLabel: item && runnerStatusLabel(item) };
  };
  const disconnected = (id: string) => {
    const status = runners.get(id)?.status;
    return status === "offline" || status === "recovering";
  };
  if (review?.terminals.length) {
    notices.push({
      tone: "warning",
      title: "Terminals close even if the move fails or you cancel it",
      message: review.terminals.map((t) => t.title).join(", "),
    });
  }
  for (const issue of review?.warnings ?? [])
    notices.push({
      tone: "warning",
      title: issue.subject,
      message: issue.cause + " " + issue.action,
    });
  for (const issue of review?.blockers ?? []) {
    if (issue.runnerId && disconnected(issue.runnerId)) {
      const status = runners.get(issue.runnerId)?.status;
      notices.push({
        tone: "warning",
        title: `${runner(issue.runnerId)} is ${status === "offline" ? "offline" : "reconnecting"}`,
        message: issue.action,
      });
    } else {
      notices.push({
        tone: "destructive",
        title: issue.subject,
        message: issue.cause + " " + issue.action,
      });
    }
  }
  if (move) {
    let tone: Notice["tone"] = "info";
    if (move.problem || move.decision === "failed") {
      tone =
        disconnected(move.sourceRunnerId) || disconnected(move.targetRunnerId)
          ? "warning"
          : "destructive";
    } else if (move.decision === "committed" && !move.cleanup.length) {
      tone = "success";
    }
    notices.push({
      tone,
      title: phaseLabel(move),
      message: move.problem
        ? move.problem.cause + " " + move.problem.action
        : !move.decision
          ? "You can close this window. The move will continue."
          : undefined,
    });
    for (const item of move.cleanup) {
      if (!item.problem && !item.remaining.length) continue;
      notices.push({
        tone: item.problem ? "warning" : "info",
        title: runner(item.runnerId),
        message: [...item.remaining, item.problem?.cause, item.problem?.action]
          .filter(Boolean)
          .join(" · "),
      });
    }
  }
  if (folder && review) {
    notices.push(
      ...sourceFolderNotices(folder, runner(review.sourceRunnerId), review.members.length > 0),
    );
  } else if (tree?.removeSourceWorktree && review) {
    notices.push({
      tone: "warning",
      title: "Ignored files such as .env will be deleted",
      message: review.members.length
        ? `After the move, ${runner(review.sourceRunnerId)} deletes its worktree, local branch, session copies and queued attachments.`
        : `After the move, ${runner(review.sourceRunnerId)} deletes its worktree and local branch.`,
    });
  } else if (tree && review?.members.length) {
    notices.push({
      tone: "info",
      title: "After the move",
      message: `${runner(review.sourceRunnerId)} removes its copies of sessions and queued attachments.`,
    });
  }
  return {
    from: source ? endpoint(source) : null,
    to: target ? endpoint(target) : null,
    folders:
      files && source && target
        ? [
            { side: "source", runner: runner(source), path: files.sourceDirectory },
            { side: "destination", runner: runner(target), path: files.targetDirectory },
          ]
        : [],
    notices,
  };
}

type TransferAction = {
  label: string;
  action: "start" | TransferControlInput["action"];
  disabled?: boolean;
  itemId?: string;
};

function transferActions(
  { pending: move, review, query, runnerList }: TransferState,
  targetId: string | undefined,
): TransferAction[] {
  if (!move) {
    if (!targetId || !query.data) return [];
    const label = query.data.owner.kind === "task" ? "Move task" : "Move session";
    const disabled = !review?.reviewKey || query.isFetching || query.isError || !!runnerList.error;
    return [{ label, action: "start", disabled }];
  }
  if (move.decision)
    return cleanupFailed(move) ? [{ label: "Retry cleanup", action: "retry_cleanup" }] : [];

  const actions: TransferAction[] = move.active
    .filter((item) => item.session || item.canCancelStart)
    .map((item) => ({ action: "stop", itemId: item.itemId, label: "Stop " + item.label }));
  if (move.phase === "waiting" && actions.length)
    actions.push({ label: "Stop work and move", action: "stop" });
  actions.unshift({ label: "Cancel move", action: "cancel" });
  return actions;
}

function useTransferCommands(
  review: TransferReview | undefined,
  move: TransferMove | undefined,
  choice: Choice,
  reset: () => void,
  query: Pick<UseQueryResult<TransferReview>, "refetch">,
) {
  const { host, saveDrafts } = useClientConnection();
  return useMutation({
    mutationFn: async ({ action, itemId }: TransferAction) => {
      if (action !== "start") {
        if (!move) throw new Error("The move has already finished.");
        return host.client.runnerTransferControl({
          ...transferOwnerOf(move),
          action,
          ...(itemId && { itemId }),
          moveId: move.moveId,
        });
      }
      if (!review?.reviewKey || !choice.targetRunnerId)
        throw new Error("Review all choices first.");
      await saveDrafts();
      return host.client.runnerTransferStart({
        ...review.owner,
        profiles: review.choices.map((p) => ({
          kind: p.kind,
          sourceProfileId: p.sourceProfileId,
          targetProfileId: p.selectedId!,
        })),
        replacements: choice.replacements,
        targetRunnerId: choice.targetRunnerId,
        reviewKey: review.reviewKey,
      });
    },
    onSuccess: (_, { action }) => {
      if (action === "start") reset();
    },
    onError: () => {
      void query.refetch();
    },
  });
}

function useTransferReview(owner: TransferOwner, choice: Choice, reset: () => void) {
  const {
    host,
    runnerChanges: { transfers },
  } = useClientConnection();
  const runnerList = useRunners();
  const runners = runnerList.data;
  const query = useQuery({
    queryKey: [...runnerQueryKeys.transferReviews, owner, choice, runners?.revision],
    queryFn: () => host.client.runnerTransferReview({ ...owner, ...choice }),
    enabled: !!runners,
    gcTime: 0,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const review = query.isPlaceholderData ? undefined : query.data;
  // Keep the selected destination visible during a recheck. Only a fresh review can start a move.
  const displayReview = choice.targetRunnerId ? query.data : review;
  const root = query.data?.owner ?? owner;
  const move = useCurrentMove(root, !!runners);
  const pending = move && (!move.decision || move.cleanup.length) ? move : undefined;
  const [movedTo, setMovedTo] = useState<string>();
  // The host removes completed moves from the live snapshot after cleanup.
  useEffect(() => {
    return transfers.store.subscribe(({ snapshots }, previous) => {
      if (snapshots[root.workspaceId] === previous.snapshots[root.workspaceId]) return;
      const current = snapshots[root.workspaceId]?.moves.find((item) => same(item, root));
      if (!current) return;
      const committed = current.decision === "committed";
      setMovedTo(committed ? current.targetRunnerId : undefined);
      if (choice.targetRunnerId && (!current.decision || committed)) reset();
    });
  }, [choice.targetRunnerId, root, transfers, reset]);
  const completed = !move && !!movedTo && movedTo === review?.sourceRunnerId;
  const preparing =
    query.isPending ||
    (query.isPlaceholderData &&
      !query.data?.worktree &&
      !query.data?.folder &&
      !!choice.targetRunnerId);
  return {
    root,
    runnerList,
    query,
    review,
    displayReview,
    pending,
    move,
    completed,
    setMovedTo,
    preparing,
  };
}

const emptyChoice: Choice = { profiles: [], replacements: [] };

function initialChoice(review: TransferReview, move: TransferMove | undefined): Choice {
  const [target] = review.targets;
  if (
    move ||
    review.blockers.length ||
    review.targets.length !== 1 ||
    !target ||
    target.blockers.length
  )
    return emptyChoice;
  return { ...emptyChoice, targetRunnerId: target.runnerId };
}

function transferIdentity(owner: TransferOwner, subject: TransferOwner, count: number) {
  if (subject.kind === "workspace_session") {
    const fromSideChat = !same(owner, subject);
    return {
      heading: "Move session",
      fromSideChat,
      scope: null,
      description: fromSideChat
        ? "Move the parent conversation and all its side chats."
        : "Continue this conversation on another runner.",
    };
  }
  const scope = count === 1 ? "1 session" : count > 1 ? `${count} sessions` : null;
  return {
    heading: "Move task",
    fromSideChat: false,
    scope,
    description: scope
      ? `Move the worktree and ${scope} to another runner.`
      : "Move the worktree to another runner.",
  };
}

export function useRunnerTransfer(owner: TransferOwner) {
  const [selection, choose] = useState<Choice | null>(null);
  const choice = selection ?? emptyChoice;
  const reset = useCallback(() => choose(emptyChoice), []);
  const state = useTransferReview(owner, choice, reset);
  const { runnerList, query, review, pending, move, completed, setMovedTo } = state;
  const { data: runners, error: runnersError, refetch: refreshRunners } = runnerList;
  const change = useTransferCommands(review, move, choice, reset, query);
  // Preselect once. A reset after a move must not start a return review.
  if (selection === null && review) choose(initialChoice(review, move));
  const { root: subject, displayReview } = state;
  const workspace = useQuery(workspaceListQueryOptions()).data?.find(
    (item) => item.workspaceId === subject.workspaceId,
  );
  const error = query.error ?? change.error ?? runnersError;
  const byId = new Map(runners?.runners.map((r) => [r.runnerId, r]));
  const summary = transferSummary(state, choice.targetRunnerId, byId);
  // A replaced model stays editable until the move starts.
  const isEditable = (row: ModelRow) =>
    !!row.problem || choice.replacements.some((c) => c.memberId === row.memberId);
  return {
    review: displayReview,
    workspace,
    title: query.data?.title,
    subject,
    ...transferIdentity(owner, subject, query.data?.members.length ?? 0),
    completed,
    changeDestination: () => {
      change.reset();
      reset();
    },
    targets: (query.data?.targets ?? []).map((target) => ({
      value: target.runnerId,
      label: byId.get(target.runnerId)?.displayName ?? target.runnerId,
      status: byId.get(target.runnerId)?.status,
      description: target.blockers.map((b) => b.cause + " " + b.action).join(" "),
      disabled: !!target.blockers.length || !!query.data?.blockers.length,
    })),
    choice,
    runtimes:
      displayReview?.choices.map((item) =>
        transferRuntime(displayReview, item, isEditable, summary.to?.name ?? "the destination"),
      ) ?? [],
    pending: !!pending,
    actions: error && !pending ? [] : transferActions(state, choice.targetRunnerId),
    summary,
    move,
    error: error?.message,
    errorTone: transferErrorTone(error),
    retry: () => {
      change.reset();
      if (runnersError) void refreshRunners();
      else void query.refetch();
    },
    loading: state.preparing && !pending && !runnersError,
    checking: query.isFetching && !query.isPending,
    submitting: change.isPending ? change.variables : undefined,
    busy: change.isPending,
    act: change.mutate,
    target: (targetRunnerId: string) => {
      if (targetRunnerId === choice.targetRunnerId) return;
      setMovedTo(undefined);
      change.reset();
      choose({ targetRunnerId, profiles: [], replacements: [] });
    },
    profile: (mapping: TransferMapping) =>
      choose({
        ...choice,
        profiles: [
          ...choice.profiles.filter((m) => m.sourceProfileId !== mapping.sourceProfileId),
          mapping,
        ],
        replacements: [],
      }),
    replace: (memberId: string, model: TransferModel) =>
      choose({
        ...choice,
        replacements: [
          ...choice.replacements.filter((m) => m.memberId !== memberId),
          { memberId, model },
        ],
      }),
  };
}
export type TransferModelProps = {
  review: TransferReview;
  runnerId: string;
  row: ModelRow;
  replace: (id: string, model: TransferModel) => void;
};

type Catalog = AgentModelCatalog | null | undefined;

const pickerRuntimes = (
  profile: TransferReview["choices"][number] | undefined,
  runtimeProfileId: string,
  catalog: Catalog,
): ModelPickerRuntime[] =>
  profile && catalog
    ? [
        {
          descriptor: RUNTIME_DESCRIPTORS_BY_KIND[profile.kind],
          runtimeProfileId,
          isEnabledForFavorites: true,
          resource: { status: "ready", catalog },
        },
      ]
    : [];

function effortOptions(catalog: Catalog, selected: TransferModel | null) {
  if (!catalog || !selected) return [];
  const variants = findCatalogModel(catalog, selected)?.variants ?? [];
  return variants.map((v) => ({ label: modelEffortLabel(v), value: v }));
}

function withSpeed(selected: TransferModel, speed: string): TransferModel {
  const model = { ...selected };
  if (speed === STANDARD_SPEED) delete model.speed;
  else model.speed = speed;
  return model;
}

function replacementLabel({ members }: TransferReview, row: ModelRow, catalog: Catalog) {
  // One session needs no title: the dialog header already names its task or chat.
  const subject =
    members.length > 1
      ? (members.find((m) => m.id === row.memberId)?.title ?? row.memberId)
      : "Replacement model";
  return row.current ? `${subject} · was ${agentModelName(row.current, catalog)}` : subject;
}

export function useTransferModels({ review, runnerId, row, replace }: TransferModelProps) {
  const { host } = useClientConnection();
  const workspace = useQuery(workspaceListQueryOptions()).data?.find(
    (w) => w.workspaceId === review.owner.workspaceId,
  );
  const access = workspace ? workspaceAccessRef(workspace, runnerId) : null;
  const profile = review.choices.find((p) => p.sourceProfileId === row.sourceProfileId);
  const result = useRuntimeModelCatalogQuery({
    runtimeRef:
      access && profile
        ? checkoutRuntimeRef(access, {
            runtimeProfileId: row.targetProfileId,
            runtimeKind: profile.kind,
          })
        : null,
    loadRuntimeCatalog: host.client.agentRuntimeLoadCatalog,
  });
  const favoriteState = useAgentModelFavorites({
    runnerId,
    saveAgentModelFavorites: host.client.workspaceUpdateAgentModelFavorites,
  });
  const selection =
    profile && row.selected
      ? { ...row.selected, runtimeKind: profile.kind, runtimeProfileId: row.targetProfileId }
      : null;
  const choose = ({ providerId, modelId, variant }: ModelPickerValue) =>
    replace(row.memberId, { providerId, modelId, ...(variant && { variant }) });
  const effort = {
    options: effortOptions(result.catalog, row.selected),
    value: row.selected?.variant,
    onSelect: (variant: string) => {
      if (row.selected) replace(row.memberId, { ...row.selected, variant });
    },
  };
  const speed = useSpeedControl({
    key: row.memberId,
    runtimeKind: profile?.kind ?? null,
    catalog: result.catalog ?? null,
    selection,
    disabled: false,
    onSelect: (speed) => {
      if (row.selected) replace(row.memberId, withSpeed(row.selected, speed));
    },
  });
  return {
    runtimes: pickerRuntimes(profile, row.targetProfileId, result.catalog),
    favoriteState,
    selection,
    choose,
    effort,
    speed,
    label: replacementLabel(review, row, result.catalog),
    error: result.error ?? result.unavailableReason,
  };
}
