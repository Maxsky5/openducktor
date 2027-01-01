import { test, expect } from "bun:test";
import {
  type SubagentRun,
  type SubagentLink,
  formatMessageContextText,
  SUBAGENT_QUESTION_HEADER,
  SUBAGENT_RESULTS_HEADER,
  toClaudeOdtToolAliases,
} from "@openducktor/contracts";
import { testRunnerWorkspace } from "../../test-support/runner-fixture";
import { workspaceSessionRecord } from "../../test-support/workspace-session-fixtures";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import {
  subagentChat,
  subagentInventoryOptions,
  updateSubagentLink,
} from "../../queries/subagents";
import { createSessionMessagesState } from "../agent-orchestrator/support/messages";
import { historyToChatMessages } from "../agent-orchestrator/support/session-history-chat-messages";
import { createSubagentLiveStore } from "../subagent-live";
import {
  createDelegationReader,
  delegationAlerts,
  delegationStopTargets,
  childTree,
} from "../side-chat-model";
import {
  listSessionSubagents,
  subagentCardDetail,
  isSubagentWaitingForInput,
} from "../session-view/subagent-activity";
import { childRuns } from "../session-view/use-child-runs";
import { agentChatKey, handoffNativeSessionOf } from "../../lib/agent-session-identity";
import { toSubagentTranscriptTarget } from "./subagent-session-key";
import { managedRunMessage, projectManagedSubagents } from "./managed-subagents";
import { buildSession, buildMessage } from "../../test-support/agent-chat-transcript-fixtures";
import { buildAgentChatTranscriptModel } from "./agent-chat-transcript-model";
import { updateTranscriptModelAtOnce } from "./agent-chat-transcript-model-build";

const scope = testRunnerWorkspace();
const parent = {
  kind: "workspace_session",
  workspaceId: scope.workspaceId,
  sessionId: "root",
} as const;
const child = { ...parent, sessionId: "child" };
const model = {
  runtimeKind: "claude",
  runtimeProfileId: "claude",
  providerId: "team",
  modelId: "opus",
} as const;
const link: SubagentLink = {
  kind: "workspace_session",
  subagentId: "review",
  title: "Review",
  parent,
  child,
  record: workspaceSessionRecord(child.sessionId, {
    runtimeKind: "claude",
    selectedModel: model,
    manualTitle: "Review",
  }),
};
const run: SubagentRun = {
  title: link.title,
  subagentId: link.subagentId,
  runId: "first",
  status: "active",
  startedAt: "2026-12-01T10:00:00Z",
  model,
  pendingInput: [],
  waitingFor: [],
};

test("the run card replaces internal parent notifications in live and reopened transcripts", () => {
  const toolMessage = (text: string) =>
    buildMessage(
      "user",
      formatMessageContextText({
        sender: { kind: "tools" },
        body: [{ kind: "text", text }],
      }),
    );
  const key = { subagentId: run.subagentId, runId: run.runId, title: run.title };
  const question = toolMessage(
    SUBAGENT_QUESTION_HEADER + "\n" + JSON.stringify({ ...key, requestId: "q" }),
  );
  const reason = { reason: "Model unavailable", correction: "Choose an enabled model." };
  const failed = { ...run, status: "failed" as const, problem: reason };
  const result =
    SUBAGENT_RESULTS_HEADER + "\n" + JSON.stringify({ ...key, outcome: "failed", problem: reason });
  const ordinary = toolMessage("A note from another tool.");
  const quoted = buildMessage("user", result);
  const partial = toolMessage(SUBAGENT_RESULTS_HEADER + "\n{");
  const answer = buildMessage("assistant", "One model was unavailable.");
  for (const live of [true, false]) {
    const messages = createSessionMessagesState("parent", [
      ...(live ? [] : [managedRunMessage(failed)]),
      question,
      toolMessage(result),
      ordinary,
      quoted,
      partial,
      answer,
    ]);
    const projected = projectManagedSubagents(messages, live ? [failed] : [], [], scope);
    expect(projected.items.filter((item) => item.role === "user")).toEqual([
      ordinary,
      quoted,
      partial,
    ]);
    expect(projected.items).toContain(answer);
    expect(projected.items.find((item) => item.meta?.kind === "subagent")?.meta).toMatchObject({
      error: reason.reason,
    });
  }
});

test("a completed card shows a readable preview and keeps the original response", () => {
  const preview = "**Actual:** `add(6, 3)` returns **3**.";
  const { meta } = managedRunMessage({ ...run, status: "succeeded", preview });
  expect(subagentCardDetail(meta, 0)).toBe("Actual: add(6, 3) returns 3.");
  expect(meta.managed?.run?.preview).toBe(preview);
});

test("a reply preview separates numeric cells without changing tabs in code", () => {
  const preview =
    "| Bed | Total |\n| --- | --- |\n| **1** | 6 |\n| 2 | 7 |\n\n```\n\treturn sum\n```";
  const { meta } = managedRunMessage({ ...run, status: "succeeded", preview });
  expect(subagentCardDetail(meta, 0)).toBe("Bed | Total\n1 | 6\n2 | 7\n\n\treturn sum");
  expect(meta.managed?.run?.preview).toBe(preview);
});

test("a link event supersedes an older inventory read and a nested session can return to its root", async () => {
  const read = Promise.withResolvers<SubagentLink[]>();
  const { queryClient } = createTestClientConnection({
    client: { subagentsList: () => read.promise },
  });
  const options = subagentInventoryOptions(parent);
  const pending = queryClient.fetchQuery(options);
  const event = { ...scope, type: "subagent_link_changed" } as const;
  const nested = {
    ...link,
    subagentId: "nested",
    parent: child,
    child: { ...parent, sessionId: "nested" },
    record: workspaceSessionRecord("nested"),
  };
  updateSubagentLink(queryClient, { ...event, subagentId: "gone", link: null });
  updateSubagentLink(queryClient, { ...event, subagentId: "nested", link: nested });
  read.resolve([{ ...link, subagentId: "gone" }, link]);
  await pending;
  const links = queryClient.getQueryData<SubagentLink[]>(options.queryKey) ?? [];
  expect(links).toEqual([link, nested]);
  const tree = childTree(links.map(subagentChat));
  expect(tree.root(nested.parent)).toEqual(parent);
  expect(tree.descendants(agentChatKey(parent)).map((chat) => chat.id)).toEqual([
    "review",
    "nested",
  ]);
  expect(tree.byChild.get(agentChatKey(child))?.id).toBe("review");
});

test("failures stay on the run card and never pin a warning to any ancestor", () => {
  const tree = childTree([subagentChat(link)]);
  for (const delivery of ["delivered", "suppressed", "failed", "unknown"] as const) {
    const failed: SubagentRun = {
      ...run,
      subagentId: "unlinked",
      status: "failed",
      delivery,
      problem: { reason: "Model disabled.", correction: "Enable it in settings." },
    };
    const alerts = delegationAlerts([{ parent: child, run: failed }], tree, () => {});
    expect(alerts.size).toBe(0);
    const transcript = projectManagedSubagents(
      createSessionMessagesState("child", []),
      [failed],
      [],
      scope,
    );
    expect(transcript.items).toMatchObject([
      { meta: { status: "error", error: "Model disabled.", managed: { run: failed } } },
    ]);
  }
});

test("only unanswered requests reach each ancestor and open the owning child", () => {
  const nested = subagentChat({
    ...link,
    parent: child,
    child: { ...child, sessionId: "nested" },
    subagentId: "nested",
    record: workspaceSessionRecord("nested"),
  });
  const tree = childTree([subagentChat(link), nested]);
  const waiting: SubagentRun = {
    ...run,
    subagentId: nested.id,
    status: "waiting",
    pendingInput: [
      { kind: "question", blocking: true, parentCanAnswer: true },
      { kind: "approval", blocking: true, parentCanAnswer: false },
    ],
  };
  const failed: SubagentRun = {
    ...waiting,
    runId: "previous",
    status: "failed",
    pendingInput: [],
    delivery: "delivered",
    problem: { reason: "Failed launch", correction: "Check the profile." },
  };
  const opened: string[] = [];
  const read = (current: SubagentRun) =>
    delegationAlerts(
      [
        { parent: child, run: current },
        { parent: child, run: failed },
      ],
      tree,
      (chat) => opened.push(chat.id),
    );
  const alerts = read(waiting);
  for (const owner of [child, parent]) {
    const requests = alerts.get(agentChatKey(owner));
    expect(requests?.map((item) => item.label)).toEqual(["2 requests"]);
    requests?.[0]?.open?.();
  }
  expect(opened).toEqual(["nested", "nested"]);
  for (const input of waiting.pendingInput) {
    const alert = read({ ...waiting, pendingInput: [input] }).get(agentChatKey(parent))?.[0];
    expect(alert?.label).toBe(input.kind === "question" ? "Question" : "Approval");
    expect(alert?.runtimeKind).toBe(waiting.model.runtimeKind);
  }
  expect(read({ ...waiting, status: "active", pendingInput: [] }).size).toBe(0);
});

test("an idle ancestor can stop nested work and an unsent result, without stopping an independent side chat", () => {
  const direct = subagentChat(link);
  const grandchild = { ...run, subagentId: "nested" };
  const rootKey = agentChatKey(parent);
  const childKey = agentChatKey(child);
  const pending = { parent: child, run: grandchild };
  const tree = childTree([direct]);
  expect(delegationStopTargets([pending], tree)).toEqual(new Set([childKey, rootKey]));
  const completed = { ...grandchild, status: "succeeded" as const };
  expect(
    delegationStopTargets(
      [{ parent: child, run: { ...completed, delivery: "pending" } }],
      tree,
    ).has(rootKey),
  ).toBe(true);
  expect(
    delegationStopTargets([{ parent: child, run: { ...completed, delivery: "delivered" } }], tree)
      .size,
  ).toBe(0);
  const { subagentId: _id, ...side } = direct;
  expect(delegationStopTargets([pending], childTree([side]))).toEqual(new Set([childKey]));
});

test("the delegation of a page changes only with its stop targets and its requests", () => {
  const read = createDelegationReader(childTree([subagentChat(link)]), () => {});
  const runs = (change: Partial<SubagentRun>) => [{ parent, run: { ...run, ...change } }];
  const active = read(runs({ status: "active" }));
  expect(read(runs({ status: "waiting", preview: "Half done" }))).toBe(active);
  const asks = read(
    runs({ pendingInput: [{ kind: "question", blocking: true, parentCanAnswer: true }] }),
  );
  expect(asks).not.toBe(active);
  expect(asks.alertsByParent.get(agentChatKey(parent))?.[0]?.label).toBe("Question");
  expect(read(runs({ status: "succeeded", delivery: "delivered" })).stopTargets.size).toBe(0);
});

test("reconnect replaces runs only for that runner and removal clears its child", () => {
  const live = createSubagentLiveStore();
  const other = { ...scope, runnerId: "other" };
  live.observe({
    ...scope,
    type: "snapshot",
    sessions: [],
    messageQueues: [],
    subagentRuns: [{ parent, run }],
  });
  const event = { type: "subagent_run_changed", parent, run } as const;
  live.observe({ ...event, ...other });
  live.observe({ ...event, ...scope, run: { ...run, status: "waiting" } });
  expect(live.read(scope).runs.map((entry) => entry.run.status)).toEqual(["waiting"]);
  live.observe({ ...scope, type: "snapshot", sessions: [], messageQueues: [], subagentRuns: [] });
  expect(live.read(scope).runs).toEqual([]);
  expect(live.read(other).runs).toEqual([{ parent, run }]);
  live.observe({ ...other, type: "subagent_link_changed", link: null, subagentId: run.subagentId });
  expect(live.read(other).runs).toEqual([]);
});

test("merges start receipt and history by run and opens the linked harness across distinct runs", () => {
  const first = {
    ...run,
    status: "succeeded",
    preview: "Fine",
    endedAt: "2026-12-01T10:00:10Z",
  } as const;
  const second = {
    ...run,
    runId: "again",
    startedAt: "2026-12-01T10:03:00Z",
    waitingFor: ["question"],
    pendingInput: [{ kind: "question", blocking: false, parentCanAnswer: true }],
  } satisfies SubagentRun;
  const history = historyToChatMessages(
    [
      {
        role: "user",
        messageId: "q",
        text: "Please check",
        state: "read",
        displayParts: [],
        timestamp: run.startedAt,
        parts: [],
        subagentRuns: [first],
      },
    ],
    { role: null },
  );
  const output = JSON.stringify({
    returned: "started",
    status: "starting",
    runId: "first",
    subagentId: "review",
  });
  const messages = createSessionMessagesState("parent", [
    ...history,
    {
      role: "tool",
      id: "receipt",
      content: output,
      timestamp: run.startedAt,
      meta: {
        kind: "tool",
        callId: "one",
        partId: "first",
        tool: toClaudeOdtToolAliases("odt_start_subagent")[0]!,
        toolType: "workflow",
        output,
        status: "completed",
      },
    },
    {
      role: "system",
      id: "native",
      timestamp: run.startedAt,
      content: "",
      meta: {
        kind: "subagent",
        partId: "review",
        correlationKey: "review",
        agent: "Review",
        status: "completed",
      },
    },
  ]);
  const restored = projectManagedSubagents(messages, [], [], scope);
  expect(restored.items.map((item) => item.meta?.kind)).toEqual(["user", "subagent", "subagent"]);
  expect(restored.items[1]?.meta).toMatchObject({ managed: { run: first } });
  const projected = projectManagedSubagents(messages, [first, second], [link], scope);
  expect(projected.items.map((message) => message.meta?.kind)).toEqual([
    "user",
    "subagent",
    "subagent",
    "subagent",
  ]);
  expect(projected.items[1]?.meta).toMatchObject({
    managed: { run: first },
    sourceSession: { runtimeKind: "claude" },
    responsePreview: "Fine",
  });
  const rows = listSessionSubagents(projected.items);
  expect(rows).toHaveLength(2);
  const meta = rows[0]!.meta;
  expect(meta.managed?.run).toEqual(second);
  expect(toSubagentTranscriptTarget({ ...meta, parentSession: null })).toMatchObject({
    runtimeKind: "claude",
    externalSessionId: "native-child",
    subagentId: "review",
  });
  expect(isSubagentWaitingForInput(meta, 1)).toBe(false);
  expect(subagentCardDetail(meta, 1)).toContain("background");
});

test("a follow-up stays after the send that started it when history timestamps the tool at completion", () => {
  const sent = Date.parse(run.startedAt);
  const followUp = { ...run, runId: "next", startedAt: new Date(sent + 71).toISOString() };
  const messages = createSessionMessagesState("parent", [
    managedRunMessage(followUp),
    {
      id: "send",
      role: "tool",
      content: "",
      timestamp: new Date(sent + 83).toISOString(),
      meta: {
        kind: "tool",
        callId: "send",
        partId: "send",
        tool: "odt_send_session_message",
        toolType: "workflow",
        status: "completed",
        startedAtMs: sent,
        endedAtMs: sent + 83,
      },
    },
    {
      role: "assistant",
      id: "ack",
      timestamp: new Date(sent + 100).toISOString(),
      content: "Sent",
    },
  ]);
  const restored = projectManagedSubagents(messages, [], [link], scope);
  expect(restored.items.map((item) => item.id)).toEqual([
    "send",
    managedRunMessage(followUp).id,
    "ack",
  ]);
});

test("streaming below an unchanged subagent updates only the answer", () => {
  const earlier = buildMessage("user", "Continue.", {
    id: "request",
    timestamp: run.startedAt,
    meta: { kind: "user", state: "read" },
  });
  const parentSession = buildSession({ externalSessionId: "parent" });
  const conversation = (version: number) => {
    const reply = buildMessage("assistant", `Answer ${version}`, {
      id: "answer",
      meta: { kind: "assistant", isFinal: false },
      timestamp: "2026-12-01T10:01:00Z",
    });
    const base = createSessionMessagesState("parent", [earlier, reply], version);
    return {
      ...parentSession,
      messages: projectManagedSubagents(base, [run], [link], { ...scope }),
    };
  };
  const session = conversation(1);
  const previous = {
    ...buildAgentChatTranscriptModel(session, { showThinkingMessages: true }),
    session,
    baseline: null,
    lifetime: null,
    showThinkingMessages: true,
  };
  const next = updateTranscriptModelAtOnce({
    previous,
    session: conversation(2),
    showThinkingMessages: true,
  });
  expect(previous.rows[1]).toMatchObject({ message: { meta: { kind: "subagent" } } });
  expect(next?.rows[1]).toBe(previous.rows[1]);
  expect(next?.rows.at(-1)).toMatchObject({ message: { content: "Answer 2" } });
});

test("saved and historical cards keep identity until the run, link or control scope changes", () => {
  const messages = createSessionMessagesState("parent", [managedRunMessage(run)]);
  const empty = createSessionMessagesState("parent");
  const saved = projectManagedSubagents(empty, [], [link], scope).items[0];
  const initial = projectManagedSubagents(messages, [], [link], scope).items[0];
  expect(saved?.meta).toMatchObject({ status: "pending", managed: { child } });
  expect(projectManagedSubagents(empty, [], [link], scope).items[0]).toBe(saved);
  expect(projectManagedSubagents(messages, [], [link], scope).items[0]).toBe(initial);
  const completed = { ...run, status: "succeeded" as const, preview: "Done" };
  const current = projectManagedSubagents(messages, [completed], [link], scope).items[0];
  expect(current?.meta).toMatchObject({ status: "completed", responsePreview: "Done" });
  expect(initial?.meta).toMatchObject({ status: "running" });

  const other = { ...scope, workspaceId: "another" };
  expect(projectManagedSubagents(messages, [], [link], other).items[0]?.meta).toMatchObject({
    managed: { controls: other },
  });
  const readonly: SubagentLink = { ...link, readOnly: true };
  const locked = projectManagedSubagents(messages, [completed], [readonly], scope).items[0];
  expect(locked?.meta).toMatchObject({ sourceSession: { externalSessionId: "native-child" } });
  expect(locked?.meta).not.toHaveProperty("managed.controls");
  expect(current?.meta).toMatchObject({ managed: { controls: scope } });
});

test("an opened child merges each live status with its own prompt, including earlier handoff members", () => {
  const first = {
    ...run,
    status: "succeeded" as const,
    delivery: "unknown" as const,
    promptPreview: "first…",
  };
  const messages = historyToChatMessages(
    [
      {
        role: "user",
        messageId: "q",
        text: "first complete prompt",
        state: "read",
        displayParts: [],
        timestamp: run.startedAt,
        parts: [],
        delegatedRun: first,
        subagentRuns: [{ ...run, subagentId: "nested" }],
      },
      {
        role: "user",
        messageId: "q2",
        text: "second prompt",
        state: "read",
        displayParts: [],
        timestamp: run.startedAt,
        parts: [],
      },
    ],
    { role: null },
  );
  const merged = childRuns(run.subagentId, messages, [
    {
      parent,
      run: { ...run, runId: "second", promptMessageId: "q2", startedAt: "2026-12-01T10:01:00Z" },
    },
    { parent, run: { ...first, delivery: "delivered" } },
    { parent, run: { ...run, subagentId: "sibling" } },
  ]);
  expect(merged).toMatchObject([
    { number: 2, run: { runId: "second", status: "active" }, prompt: "second prompt" },
    { number: 1, run: { runId: "first", delivery: "delivered" }, prompt: "first complete prompt" },
  ]);
});

test("task cards open the current handoff profile even when the source record is first", () => {
  const from = {
    runnerId: scope.runnerId,
    role: "build",
    runtimeKind: "codex",
    runtimeProfileId: "initial",
    externalSessionId: "from",
    workingDirectory: "/repo",
    startedAt: run.startedAt,
    selectedModel: null,
  } as const;
  const to = {
    ...from,
    runtimeKind: "claude" as const,
    runtimeProfileId: "review-team",
    externalSessionId: "to",
  };
  const chat = {
    kind: "task_session",
    workspaceId: scope.workspaceId,
    taskId: "t",
    role: "build",
    first: handoffNativeSessionOf(from),
  } as const;
  const handoff = {
    links: [
      {
        runnerId: scope.runnerId,
        from: handoffNativeSessionOf(from),
        to: handoffNativeSessionOf(to),
        firstMessageId: "m",
        partialHistory: false,
      },
    ],
  };
  const link: SubagentLink = {
    kind: "task_session",
    parent: { ...chat, first: { ...chat.first, externalSessionId: "parent" } },
    child: chat,
    subagentId: run.subagentId,
    title: run.title,
    records: [{ ...from, handoff }, to],
  };
  const messages = createSessionMessagesState("parent");
  const before = projectManagedSubagents(messages, [run], [{ ...link, records: [from] }], scope);
  const after = projectManagedSubagents(messages, [run], [link], scope);
  expect(before.items[0]?.meta).toMatchObject({ sourceSession: { externalSessionId: "from" } });
  expect(after.items[0]?.meta).toMatchObject({
    sourceSession: {
      runtimeKind: "claude",
      runtimeProfileId: "review-team",
      externalSessionId: "to",
    },
  });
});

test("a running launch replaces only its own tool row even when sibling titles match", () => {
  const calls = ["a", "b", "other"].map((clientRequestId) => ({
    role: "tool" as const,
    id: clientRequestId,
    content: "Waiting",
    timestamp: run.startedAt,
    meta: {
      kind: "tool" as const,
      callId: clientRequestId,
      partId: clientRequestId,
      tool: "mcp__openducktor__odt_start_subagent",
      toolType: "workflow" as const,
      status: "running" as const,
      input: { clientRequestId, title: run.title, mode: "wait" },
    },
  }));
  const rows = projectManagedSubagents(
    createSessionMessagesState("parent", calls),
    [
      { ...run, subagentId: "second", runId: "two", clientRequestId: "b" },
      { ...run, clientRequestId: "a" },
    ],
    [],
    scope,
  ).items;
  expect(rows).toHaveLength(3);
  expect(rows[0]?.meta).toMatchObject({ kind: "subagent", managed: { subagentId: "review" } });
  expect(rows[1]?.meta).toMatchObject({ kind: "subagent", managed: { subagentId: "second" } });
  expect(rows[2]?.meta).toMatchObject({ kind: "tool", callId: "other" });
});

test("shows unverified ownership and a failed launch without fabricating a session", () => {
  const failed: SubagentRun = {
    ...run,
    subagentId: "unlinked",
    status: "failed",
    problem: { reason: "Missing profile.", correction: "Choose an available profile." },
  };
  const projection = projectManagedSubagents(
    createSessionMessagesState("parent"),
    [failed],
    [link],
    scope,
  );
  const rows = listSessionSubagents(projection.items);
  expect(rows).toHaveLength(2);
  expect(subagentCardDetail(rows[0]!.meta, 0)).toContain("History unavailable");
  expect(subagentCardDetail(rows[1]!.meta, 0)).toContain("Missing profile");
  expect(toSubagentTranscriptTarget({ ...rows[1]!.meta, parentSession: null })).toBeNull();
});
