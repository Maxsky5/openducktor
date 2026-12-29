import { selectedRunnerId } from "../../ports/runner-registry-port";
import {
  SUBAGENT_RESEND_WARNING,
  type AgentChatRef,
  type AgentSessionHistoryMessage,
  type AgentSessionLiveRef,
  type RunnerWorkspaceRef,
  type SubagentLink,
  type SubagentRun,
} from "@openducktor/contracts";
import { canResendSubagentResult } from "@openducktor/core";
import { Effect } from "effect";
import { turnMatchesMessage } from "../../domain/agent-session-message-fingerprint";
import { handoffChatKey } from "../../domain/handoff-chat-key";
import { toHostOperationError } from "../../effect/host-errors";
import type {
  AgentSessionTurnRecord,
  AgentSessionTurnSessionKey,
  AgentSessionTurnStorePort,
} from "../../ports/agent-session-turn-store-port";
import type { SavedSubagent, SideChatStorePort } from "../../ports/side-chat-store-port";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import type { RuntimeHandoffCommandDependencies } from "../agent-sessions/runtime-handoff-command-types";
import { readHistoryTurns, withHistoryTurnReads } from "../runtimes/session-history-turn-reads";
import { parentCanAnswer } from "./subagent-input";
import { unlinkedLaunchCards } from "./subagent-launch-history";
import { conversation, type SubagentParents } from "./subagent-parent";
import { promptPreview, replyPreview } from "./subagent-results";
import {
  type Conversation,
  type Delegation,
  type Run,
  type SubagentRuns,
  createDelegation,
  createRun,
  invalidSubagent,
  runTarget,
} from "./subagent-runs";

function childMembers(link: SubagentLink): Conversation[] {
  if (link.kind === "task_session")
    return link.records.map((record) => conversation(link.child, record.runnerId, record));
  const { record } = link;
  const {
    runtimeKind,
    runtimeProfileId,
    externalSessionId,
    executionTarget: { workingDirectory },
  } = record;
  if (!externalSessionId) return [];
  const previous =
    record.handoff?.links.map(({ from, runnerId }) => conversation(link.child, runnerId, from)) ??
    [];
  return [
    ...previous,
    conversation(link.child, record.runnerId, {
      runtimeKind,
      runtimeProfileId,
      externalSessionId,
      workingDirectory,
    }),
  ];
}

const historyIssue = {
  reason: "The saved turn could not be verified against runtime history.",
  correction: "Open the subagent and check the available messages. No work has restarted.",
};
const deliveryIssue = {
  reason: "The saved turns do not confirm receipt of this result.",
  correction: SUBAGENT_RESEND_WARNING,
};
type MemberTurns = { member: Conversation; turns: AgentSessionTurnRecord[] };

function turnRunId(
  turn: AgentSessionTurnRecord,
  session: SavedSubagent | Delegation,
): string | undefined {
  if (turn.delegation?.runId !== undefined) return turn.delegation.runId;
  // The launch receipt can reach storage before the first turn has its run ID.
  if (turn.userMessageId !== session.firstMessageId) return;
  return "delegation" in session ? session.delegation.firstRunId : session.runs[0]!.view.runId;
}

function restoreTurns(
  saved: SavedSubagent,
  parent: Conversation,
  children: MemberTurns[],
  parentTurns: AgentSessionTurnRecord[],
): Delegation {
  const { delegation, firstMessageId, link } = saved;
  const { firstRunId } = delegation;
  const session = createDelegation(link.subagentId, parent, delegation);
  session.child = children.at(-1)!.member;
  if (firstMessageId) session.firstMessageId = firstMessageId;
  const delivered = new Set<string>();
  for (const turn of parentTurns) {
    for (const { subagentId, runId } of turn.delegation?.resultOf ?? []) {
      if (subagentId === session.id) delivered.add(runId);
    }
  }

  const record = link.kind === "workspace_session" ? link.record : link.records[0]!;
  const runsById = new Map<string, Run>();
  const runFor = (member: Conversation, runId: string, turn?: AgentSessionTurnRecord) => {
    const existing = runsById.get(runId);
    if (existing) return existing;
    const model = turn?.model ?? record.selectedModel;
    if (!model)
      throw invalidSubagent("The subagent has no saved model. Check its runtime history.");
    const run = createRun(session, {
      ...runTarget(member, model),
      runId,
      title: link.title,
      promptMessageId: turn?.userMessageId ?? firstMessageId ?? undefined,
      status: turn || firstMessageId ? "unconfirmed" : "delivery_unknown",
      problem: historyIssue,
      startedAt:
        turn?.startedAt ??
        ("createdAt" in record ? new Date(record.createdAt).toISOString() : record.startedAt),
    });
    run.historical = true;
    runsById.set(runId, run);
    return run;
  };
  for (const { member, turns } of children) {
    for (const turn of turns) {
      const id = turnRunId(turn, saved);
      if (!id) continue;
      const run = runFor(member, id, turn);
      run.lastMessageId = turn.userMessageId;
      const terminal = turn.delegation?.terminal;
      if (!terminal) continue;
      run.order = Date.parse(turn.end?.completedAt ?? turn.startedAt);
      const { problem: _, ...view } = run.view;
      const confirmed = delivered.has(id);
      run.view = {
        ...view,
        status: terminal,
        endedAt: turn.end?.completedAt,
        delivery: confirmed ? "delivered" : "unknown",
        ...(!confirmed && { deliveryProblem: deliveryIssue }),
        ...(terminal === "failed" && {
          problem: {
            reason: "The subagent turn failed.",
            correction: "Open its runtime history to inspect the failure.",
          },
        }),
      };
    }
  }
  const first = runFor(children[0]!.member, firstRunId);
  session.runs.push(first);
  for (const run of runsById.values()) {
    if (run !== first) session.runs.push(run);
  }
  return session;
}

const turnsByPrompt = (turns: AgentSessionTurnRecord[]): Map<string, AgentSessionTurnRecord> =>
  new Map(turns.map((turn) => [turn.userMessageId, turn]));

function readOutcomes(
  session: Delegation,
  prompts: Map<string, AgentSessionTurnRecord>,
  history: AgentSessionHistoryMessage[],
) {
  const entries = new Map<string, AgentSessionHistoryMessage>();
  const verified = new Map<AgentSessionHistoryMessage, string>();
  const reports = new Map<string, string>();
  let runId: string | undefined;
  for (const entry of history) {
    entries.set(entry.messageId, entry);
    if (entry.role === "user") {
      const turn = prompts.get(entry.messageId);
      runId = turn && turnMatchesMessage(turn, entry.text) ? turnRunId(turn, session) : undefined;
      if (runId) verified.set(entry, runId);
    } else if (runId && entry.role === "assistant" && entry.reportedModelId) {
      reports.set(runId, entry.reportedModelId);
    }
  }
  for (const run of session.runs) {
    if (!run.historical || run.outcome || !run.lastMessageId) continue;
    const turn = prompts.get(run.lastMessageId);
    if (!turn || turnRunId(turn, session) !== run.view.runId) continue;
    const initialPrompt = run.view.promptMessageId && entries.get(run.view.promptMessageId);
    if (initialPrompt && verified.get(initialPrompt) === run.view.runId)
      run.view = { ...run.view, promptPreview: promptPreview(initialPrompt.text) };
    const prompt = entries.get(turn.userMessageId);
    const reply = turn.end?.finalMessageId ? entries.get(turn.end.finalMessageId) : undefined;
    if (
      !prompt ||
      verified.get(prompt) !== run.view.runId ||
      (turn.end?.finalMessageId && reply?.role !== "assistant") ||
      (reply?.role === "assistant" &&
        reply.questionRequest &&
        !parentCanAnswer(reply.questionRequest))
    ) {
      run.view = { ...run.view, problem: historyIssue };
      continue;
    }
    const executedModel = reports.get(run.view.runId);
    if (executedModel) run.view = { ...run.view, executedModel };
    const status = run.view.status;
    if (status === "succeeded" && turn.end?.outcome === "completed") {
      run.outcome = {
        status,
        reply: reply ? { messageId: reply.messageId, text: reply.text } : null,
      };
      const { problem: _, ...view } = run.view;
      run.view = { ...view, preview: reply && replyPreview(reply.text) };
    } else if (status === "cancelled") run.outcome = { status };
    else if (status === "failed" && run.view.problem)
      run.outcome = { status, problem: run.view.problem };
  }
  return verified;
}

function projectRunPrompts(
  session: Delegation,
  turns: AgentSessionTurnRecord[],
  history: AgentSessionHistoryMessage[],
): AgentSessionHistoryMessage[] {
  const verified = readOutcomes(session, turnsByPrompt(turns), history);
  const views = new Map(session.runs.map(({ view }) => [view.runId, view]));
  return history.map((message) => {
    const id = verified.get(message);
    const delegatedRun = id && views.get(id);
    return delegatedRun && delegatedRun.promptMessageId === message.messageId
      ? { ...message, delegatedRun }
      : message;
  });
}

export function createSubagentHistory(
  deps: Pick<RuntimeHandoffCommandDependencies, "readHistory" | "resolveOwner"> & {
    parents: SubagentParents;
    runs: SubagentRuns;
    store: Pick<SideChatStorePort, "listSubagents" | "findBySession" | "findLaunch">;
    owners: Pick<WorkspaceSessionStorePort, "listRuntimeOwners">;
    turns: Pick<AgentSessionTurnStorePort, "listTurns" | "listUnreportedSubagents">;
  },
) {
  const { runs, store } = deps;
  const list = (workspaceId: string, filter?: Parameters<SideChatStorePort["listSubagents"]>[1]) =>
    store
      .listSubagents({ workspaceId }, filter)
      .pipe(Effect.mapError((cause) => toHostOperationError(cause, "subagents.list")));
  const turnsFor = (session: AgentSessionTurnSessionKey) => readHistoryTurns(deps.turns, session);
  const parentHistory = (chat: AgentChatRef) =>
    Effect.gen(function* () {
      const { active, links, record } = yield* deps.resolveOwner(chat);
      const runnerId = record?.runnerId ?? (yield* selectedRunnerId);
      const members = [
        ...links.map(({ from, runnerId }) => ({ ...from, runnerId })),
        { ...active, runnerId },
      ];
      const turns = yield* Effect.forEach(members, turnsFor);
      return { parent: conversation(chat, runnerId, active), parentTurns: turns.flat() };
    });
  const restore = (saved: SavedSubagent, source = parentHistory(saved.link.parent)) =>
    Effect.gen(function* () {
      const found = runs.sessions.get(saved.link.subagentId);
      if (found) return found;
      const members = childMembers(saved.link);
      if (!members.length)
        return yield* invalidSubagent(
          "The saved subagent has no runtime session. Restore its owner.",
        );
      const children = yield* Effect.forEach(members, (member) =>
        turnsFor(member.target).pipe(Effect.map((turns) => ({ member, turns }))),
      );
      const { parent, parentTurns } = yield* source;
      const concurrent = runs.sessions.get(saved.link.subagentId);
      if (concurrent) return concurrent;
      const session = yield* Effect.try({
        try: () => restoreTurns(saved, parent, children, parentTurns),
        catch: (cause) => toHostOperationError(cause, "subagent.history"),
      });
      runs.register(session);
      return session;
    });
  const memberForRef = (ref: AgentSessionLiveRef) =>
    Effect.gen(function* () {
      const live = runs.byRef(ref);
      if (live) return live;
      const row = yield* store
        .findBySession(ref)
        .pipe(Effect.mapError((cause) => toHostOperationError(cause, "subagent.member")));
      if (!row?.delegation) return;
      const saved = yield* store
        .findLaunch(row.parent, row.delegation.clientRequestId)
        .pipe(Effect.mapError((cause) => toHostOperationError(cause, "subagent.receipt")));
      if (!saved)
        return yield* invalidSubagent(
          "The parent no longer owns this subagent. Reopen the current session.",
        );
      return yield* restore(saved);
    });
  // A session opened before its parent still needs its ancestors for Stop and handoff.
  const forRef = (ref: AgentSessionLiveRef) =>
    Effect.gen(function* () {
      const known = runs.byRef(ref);
      if (known) return known;
      const session = yield* memberForRef(ref);
      let parent = session?.parent.target;
      while (parent && !runs.byRef(parent)) {
        parent = (yield* memberForRef(parent))?.parent.target;
      }
      return session;
    }).pipe(withHistoryTurnReads);
  const needsReplies = (session: Delegation) =>
    session.runs.some((run) => run.historical && !run.outcome);
  const readReplies = (session: Delegation, link: SubagentLink) =>
    Effect.gen(function* () {
      if (!needsReplies(session)) return;
      for (const member of childMembers(link)) {
        const turns = yield* turnsFor(member.target);
        const read = yield* Effect.result(deps.readHistory(member.target));
        if (read._tag === "Success") {
          readOutcomes(session, turnsByPrompt(turns), read.success);
          continue;
        }

        const affectedRunIds = new Set(turns.map((turn) => turnRunId(turn, session)));
        for (const run of session.runs) {
          if (run.historical && !run.outcome && affectedRunIds.has(run.view.runId))
            run.view = { ...run.view, problem: historyIssue };
        }
      }
    });
  const refreshReceipts = (chat: AgentChatRef) =>
    Effect.gen(function* () {
      const { parentTurns } = yield* parentHistory(chat);
      for (const turn of parentTurns) {
        for (const key of turn.delegation?.resultOf ?? []) {
          const run = runs.lookup(key);
          if (!run || handoffChatKey(run.session.parent.chat) !== handoffChatKey(chat)) continue;
          if (canResendSubagentResult(run.view) || run.view.delivery === "pending")
            runs.markDelivery(run, "delivered");
        }
      }
    });
  const get = (workspaceId: string, subagentId: string, details = false) =>
    Effect.gen(function* () {
      let session = runs.sessions.get(subagentId);
      if (session && session.parent.chat.workspaceId !== workspaceId) return;
      if (session && (!details || !needsReplies(session))) return session;
      const [saved] = yield* list(workspaceId, { id: subagentId });
      if (!saved) return;
      session = yield* restore(saved);
      if (details) yield* readReplies(session, saved.link);
      return session;
    });
  const ownerOf = (ref: AgentSessionLiveRef) =>
    Effect.gen(function* () {
      const owners = yield* deps.owners
        .listRuntimeOwners({
          workspaceId: ref.workspaceId,
          filter: {
            runtimeKind: ref.runtimeKind,
            externalSessionIds: [ref.externalSessionId],
            runnerId: ref.runnerId,
          },
        })
        .pipe(Effect.mapError((cause) => toHostOperationError(cause, "subagent.owners")));
      if (owners.length !== 1) return;
      const owner = owners[0]!;
      const chat = yield* deps.parents.chatOf({ workspaceId: ref.workspaceId, owner }, true);
      return { owner, chat };
    });

  /**
   * The subagents of a runner that can still owe a result to their parent, and those that used one
   * of `sessions`. An archived subagent and one of a closed task owe nothing.
   */
  const unreported = (scope: RunnerWorkspaceRef, sessions: readonly AgentSessionTurnSessionKey[]) =>
    Effect.gen(function* () {
      const key = (ref: AgentSessionTurnSessionKey) =>
        JSON.stringify([ref.runnerId, ref.runtimeKind, ref.externalSessionId]);
      const found = new Set(
        [...sessions, ...(yield* deps.turns.listUnreportedSubagents(scope))].map(key),
      );
      if (!found.size) return [];
      return (yield* list(scope.workspaceId)).filter(
        ({ link, readOnly }) =>
          !readOnly && childMembers(link).some(({ target }) => found.has(key(target))),
      );
    });

  // Stop and handoff must see the whole saved tree even before any session has been opened.
  const hydrate = (refs: readonly AgentSessionLiveRef[]) =>
    Effect.gen(function* () {
      const chats = new Map<string, AgentChatRef>();
      for (const ref of refs) {
        const known = runs.byRef(ref)?.child;
        if (known) {
          chats.set(handoffChatKey(known.chat), known.chat);
          continue;
        }
        const saved = yield* ownerOf(ref);
        if (!saved) continue;
        if (saved.owner.delegated) yield* memberForRef(ref);
        chats.set(handoffChatKey(saved.chat), saved.chat);
      }
      for (const parent of chats.values()) {
        const children = yield* list(parent.workspaceId, { parent });
        if (!children.length) continue;
        const source = yield* Effect.cached(parentHistory(parent));
        for (const child of children) {
          yield* restore(child, source);
          const chat = child.link.child;
          chats.set(handoffChatKey(chat), chat);
        }
      }
    }).pipe(withHistoryTurnReads);

  const project = (ref: AgentSessionLiveRef, history: AgentSessionHistoryMessage[]) =>
    Effect.gen(function* () {
      if (!history.length) return history;
      const saved = yield* ownerOf(ref);
      if (!saved) return history;
      const { chat, owner } = saved;
      const children = yield* list(ref.workspaceId, { parent: chat });
      const turns = turnsFor(ref);
      const cards = yield* unlinkedLaunchCards(
        history,
        new Set(children.map(({ link }) => link.subagentId)),
        owner,
        turns,
      );
      const delegated = owner.delegated && (yield* memberForRef(ref));
      const projected = delegated
        ? projectRunPrompts(delegated, yield* turns, history)
        : [...history];
      const add = (index: number, view: SubagentRun) => {
        const entry = projected[index]!;
        projected[index] = { ...entry, subagentRuns: [...(entry.subagentRuns ?? []), view] };
      };
      for (const { index, run } of cards) add(index, run);
      if (!children.length) return projected;
      const parent = yield* Effect.cached(parentHistory(chat));
      const timestamps: number[] = [];
      for (const child of children) {
        const session = yield* restore(child, parent);
        yield* readReplies(session, child.link);
        for (const { view } of session.runs) {
          const startedAt = Date.parse(view.startedAt);
          const index = projected.findLastIndex(({ timestamp }, i) => {
            timestamps[i] ??= Date.parse(timestamp);
            return timestamps[i] <= startedAt;
          });
          add(Math.max(0, index), view);
        }
      }
      return projected;
    }).pipe(withHistoryTurnReads);
  return {
    list,
    restore,
    get,
    forRef,
    project,
    hydrate,
    refreshReceipts,
    unreported,
    turnsFor,
    parentHistory,
    readReplies,
    readHistory: deps.readHistory,
  };
}
export type SubagentHistory = ReturnType<typeof createSubagentHistory>;
