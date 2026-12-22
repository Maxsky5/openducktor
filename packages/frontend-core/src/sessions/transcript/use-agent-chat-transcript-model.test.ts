import "../../test-support/dom-environment";
import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { render, renderHook } from "@testing-library/react";
import type { AgentSkillReference } from "@openducktor/core";
import { act, createElement, useSyncExternalStore } from "react";
import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import { createAgentSessionsStore } from "../agent-sessions-store";
import { AgentSessionsContext } from "../session-contexts";
import { createSessionMessagesState } from "../agent-orchestrator/support/messages";
import { createAnimationFrameTestDriver } from "../../test-support/animation-frame-test-driver";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { createAgentSessionFixture } from "../../test-support/shared-test-fixtures";
import type { AgentChatTranscriptSession } from "./agent-chat-transcript.types";
import { buildMessage, buildSession } from "../../test-support/agent-chat-transcript-fixtures";
import { toAgentChatTranscriptSession } from "./agent-chat-transcript-session";
import { AgentChatTranscriptCacheProvider } from "./agent-chat-transcript-cache-provider";
import { withClaudeSkillMentions } from "./claude-skill-mentions";
import { useAgentChatTranscriptModel } from "./use-agent-chat-transcript-model";

const actEnvironment: typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
} = globalThis;
const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;

type HarnessProps = {
  session: AgentChatTranscriptSession | null;
  showThinkingMessages: boolean;
};

type HookResult = ReturnType<typeof useAgentChatTranscriptModel>;

const animationFrameDriver = createAnimationFrameTestDriver();

const flushTranscriptDerivation = async (
  isDone: () => boolean,
  { timeoutMs }: { timeoutMs: number },
): Promise<void> => {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    await animationFrameDriver.flushFrames();
    await animationFrameDriver.flushTimers(1);
    if (isDone()) {
      return;
    }
  }

  throw new Error("Timed out waiting for transcript row derivation.");
};

/** Runs the chunked builds and the keeper passes that fake timers hold. */
const runTimers = async (): Promise<void> => {
  await act(async () => {
    jest.runAllTimers();
  });
};

const createLargeSession = (
  externalSessionId: string,
  messageCount = 500,
): AgentChatTranscriptSession => {
  const messages = Array.from({ length: messageCount }, (_, index) => {
    const turnIndex = Math.floor(index / 2);
    if (index % 2 === 0) {
      return buildMessage("user", `Question ${turnIndex}`, { id: `user-${turnIndex}` });
    }

    return buildMessage("assistant", `Answer ${turnIndex}`, { id: `assistant-${turnIndex}` });
  });

  return buildSession({
    externalSessionId,
    messages: createSessionMessagesState(externalSessionId, messages, 1),
  });
};

const mountHarness = async (props: HarnessProps) => {
  const harness = createHookHarness(
    (nextProps: HarnessProps): HookResult => useAgentChatTranscriptModel(nextProps),
    props,
  );

  await harness.mount();
  return harness;
};

describe("useAgentChatTranscriptModel", () => {
  beforeEach(() => {
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    animationFrameDriver.install();
  });

  afterEach(() => {
    animationFrameDriver.restore();
    if (previousActEnvironment === undefined) {
      delete actEnvironment.IS_REACT_ACT_ENVIRONMENT;
      return;
    }
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  });

  test("starts cache-miss sessions with lightweight rows until post-paint derivation completes", async () => {
    const session = createLargeSession("session-cache-miss");
    const { result, unmount } = renderHook(useAgentChatTranscriptModel, {
      initialProps: { session, showThinkingMessages: true },
    });

    expect(result.current.transcriptState.rows).toEqual([]);
    expect(result.current.isTranscriptModelMissing).toBe(true);

    await flushTranscriptDerivation(() => result.current.hasCurrentRowsForActiveSession, {
      timeoutMs: 1_000,
    });

    expect(result.current.transcriptState.rows.length).toBeGreaterThan(0);
    expect(result.current.hasCurrentRowsForActiveSession).toBe(true);
    unmount();
  });

  test("builds a small cache miss on the first render after a session switch", () => {
    const initialSession = buildSession({
      externalSessionId: "session-small-cache-miss-initial",
      messages: [buildMessage("assistant", "Initial", { id: "assistant-initial" })],
    });
    const switchedSession = buildSession({
      externalSessionId: "session-small-cache-miss-target",
      messages: [buildMessage("assistant", "Ready at once", { id: "assistant-target" })],
    });
    const observedStates: HookResult[] = [];
    const Probe = (props: HarnessProps) => {
      observedStates.push(useAgentChatTranscriptModel(props));
      return null;
    };

    const rendered = render(
      createElement(Probe, {
        session: initialSession,
        showThinkingMessages: true,
      }),
    );

    const observationsBeforeSwitch = observedStates.length;
    rendered.rerender(
      createElement(Probe, {
        session: switchedSession,
        showThinkingMessages: true,
      }),
    );

    const firstRender = observedStates[observationsBeforeSwitch];
    expect(firstRender?.hasCurrentRowsForActiveSession).toBe(true);
    expect(
      firstRender?.transcriptState.rows.flatMap((row) =>
        row.kind === "message" ? [row.message.content] : [],
      ),
    ).toEqual(["Ready at once"]);

    rendered.unmount();
  });

  test("discards stale derivation after switching sessions before queued work runs", async () => {
    const firstSession = createLargeSession("session-stale-a");
    const secondSession = createLargeSession("session-stale-b");
    const harness = await mountHarness({
      session: firstSession,
      showThinkingMessages: true,
    });

    await harness.update({
      session: secondSession,
      showThinkingMessages: true,
    });
    await flushTranscriptDerivation(() => harness.getLatest().hasCurrentRowsForActiveSession, {
      timeoutMs: 1_000,
    });

    const rowKeys = harness.getLatest().transcriptState.rows.map((row) => row.key);
    const secondSessionKey = agentSessionIdentityKey(secondSession);
    expect(rowKeys.length).toBeGreaterThan(0);
    expect(rowKeys.every((key) => key.startsWith(`${secondSessionKey}:`))).toBe(true);
    await harness.unmount();
  });

  test("continues in-flight derivation across unrelated same-revision session updates", async () => {
    const session = createLargeSession("session-same-revision");
    const harness = await mountHarness({
      session,
      showThinkingMessages: true,
    });

    for (let updateIndex = 0; updateIndex < 5; updateIndex += 1) {
      await harness.update({
        session: {
          ...session,
          title: `Updated title ${updateIndex}`,
        },
        showThinkingMessages: true,
      });
      await animationFrameDriver.flushTimers(1);
    }

    expect(harness.getLatest().transcriptState.rows.length).toBeGreaterThan(0);
    expect(harness.getLatest().hasCurrentRowsForActiveSession).toBe(true);
    await harness.unmount();
  });

  test("updates a large running session tail append immediately without waiting for derivation", async () => {
    const session = createLargeSession("session-tail-append");
    const harness = await mountHarness({
      session,
      showThinkingMessages: true,
    });
    await flushTranscriptDerivation(() => harness.getLatest().hasCurrentRowsForActiveSession, {
      timeoutMs: 1_000,
    });
    const prefixRow = harness.getLatest().transcriptState.rows[0];

    const nextSession = {
      ...session,
      messages: createSessionMessagesState(
        "session-tail-append",
        [
          ...session.messages.items,
          buildMessage("assistant", "Follow-up", { id: "assistant-new" }),
        ],
        session.messages.version + 1,
      ),
    };
    await harness.update({
      session: nextSession,
      showThinkingMessages: true,
    });

    const latest = harness.getLatest();
    expect(latest.hasCurrentRowsForActiveSession).toBe(true);
    expect(latest.isTranscriptModelPending).toBe(false);
    expect(latest.transcriptState.rows[0]).toBe(prefixRow);
    expect(
      latest.transcriptState.rows.some(
        (row) => row.kind === "message" && row.message.id === "assistant-new",
      ),
    ).toBe(true);
    await harness.unmount();
  });

  test("tail append with a duplicate message id preserves the existing prefix", async () => {
    const session = createLargeSession("session-tail-append-duplicate-id");
    const harness = await mountHarness({
      session,
      showThinkingMessages: true,
    });
    await flushTranscriptDerivation(() => harness.getLatest().hasCurrentRowsForActiveSession, {
      timeoutMs: 1_000,
    });
    const previousRows = harness.getLatest().transcriptState.rows;
    const prefixRow = previousRows[0];
    const previousRowCount = previousRows.length;

    await harness.update({
      session: {
        ...session,
        messages: createSessionMessagesState(
          "session-tail-append-duplicate-id",
          [
            ...session.messages.items,
            buildMessage("assistant", "Duplicate id tail", {
              id: "assistant-0",
              meta: { kind: "assistant", isFinal: false },
            }),
          ],
          session.messages.version + 1,
        ),
      },
      showThinkingMessages: true,
    });

    const latestRows = harness.getLatest().transcriptState.rows;
    expect(harness.getLatest().hasCurrentRowsForActiveSession).toBe(true);
    expect(latestRows[0]).toBe(prefixRow);
    expect(latestRows).toHaveLength(previousRowCount + 1);
    const tailRow = latestRows.at(-1);
    expect(tailRow?.kind === "message" ? tailRow.message.content : null).toBe("Duplicate id tail");
    await harness.unmount();
  });

  test("finalizes a large running session streaming assistant tail update immediately", async () => {
    const baseSession = createLargeSession("session-tail-finalize");
    const streamingAssistant = buildMessage("assistant", "Streaming", {
      id: "assistant-streaming",
      meta: { kind: "assistant", isFinal: false, agentRole: "build" },
    });
    const session = {
      ...baseSession,
      messages: createSessionMessagesState(
        "session-tail-finalize",
        [...baseSession.messages.items, streamingAssistant],
        2,
      ),
    };
    const harness = await mountHarness({
      session,
      showThinkingMessages: true,
    });
    await flushTranscriptDerivation(() => harness.getLatest().hasCurrentRowsForActiveSession, {
      timeoutMs: 1_000,
    });
    const prefixRow = harness.getLatest().transcriptState.rows[0];
    expect(harness.getLatest().transcriptState.activeStreamingAssistantMessageId).toBe(
      "assistant-streaming",
    );

    const finalizedAssistant = buildMessage("assistant", "Done", {
      id: "assistant-streaming",
      meta: { kind: "assistant", isFinal: true, agentRole: "build", durationMs: 4_000 },
    });
    await harness.update({
      session: {
        ...session,
        messages: createSessionMessagesState(
          "session-tail-finalize",
          [...baseSession.messages.items, finalizedAssistant],
          3,
        ),
      },
      showThinkingMessages: true,
    });
    await flushTranscriptDerivation(() => harness.getLatest().hasCurrentRowsForActiveSession, {
      timeoutMs: 1_000,
    });

    const latest = harness.getLatest();
    expect(latest.hasCurrentRowsForActiveSession).toBe(true);
    expect(latest.isTranscriptModelPending).toBe(false);
    expect(latest.transcriptState.rows[0]).toBe(prefixRow);
    expect(latest.transcriptState.activeStreamingAssistantMessageId).toBeNull();
    expect(
      latest.transcriptState.rows.some(
        (row) => row.kind === "turn_duration" && row.durationMs === 4_000,
      ),
    ).toBe(true);
    await harness.unmount();
  });

  test("updates Claude skill transcript rows during assistant streaming", async () => {
    const skills: AgentSkillReference[] = [
      { id: "review", name: "review", path: "/skills/review" },
    ];
    const baseSession = createLargeSession("claude-skill-stream");
    const messages = [
      buildMessage("user", "/review", {
        id: "skill-request",
        meta: { kind: "user", state: "read", parts: [{ kind: "text", text: "/review" }] },
      }),
      ...baseSession.messages.items,
    ];
    const project = (content: string, version: number) =>
      withClaudeSkillMentions(
        {
          ...baseSession,
          runtimeKind: "claude",
          messages: createSessionMessagesState(
            baseSession.externalSessionId,
            [
              ...messages,
              buildMessage("assistant", content, {
                id: "streaming-assistant",
                meta: { kind: "assistant", isFinal: false, agentRole: "build" },
              }),
            ],
            version,
          ),
        },
        skills,
      );
    const harness = await mountHarness({
      session: project("Streaming", 1),
      showThinkingMessages: true,
    });
    try {
      await flushTranscriptDerivation(() => harness.getLatest().hasCurrentRowsForActiveSession, {
        timeoutMs: 1_000,
      });

      for (const version of [2, 3]) {
        const content = `Streaming update ${version}`;
        await harness.update({ session: project(content, version), showThinkingMessages: true });

        const latest = harness.getLatest();
        expect(latest.hasCurrentRowsForActiveSession).toBe(true);
        expect(latest.isTranscriptModelPending).toBe(false);
        expect(latest.transcriptState.rows.at(-1)).toMatchObject({
          kind: "message",
          message: { id: "streaming-assistant", content },
        });
        expect(latest.transcriptState.rows[0]).toMatchObject({
          kind: "message",
          message: {
            meta: {
              parts: [
                { kind: "text", text: "/review" },
                { kind: "skill_mention", skill: skills[0] },
              ],
            },
          },
        });
      }
    } finally {
      await harness.unmount();
    }
  });

  test.each([
    { field: "title", title: "Review the current branch", path: "/skills/review" },
    { field: "path", title: "Review changes", path: "/workspace/skills/review" },
  ])(
    "refreshes loaded Claude skill $field when the catalog changes without new messages",
    async ({ field, title, path }) => {
      const initialSkill: AgentSkillReference = {
        id: "review",
        name: "review",
        title: "Review changes",
        path: "/skills/review",
      };
      const updatedSkill: AgentSkillReference = {
        ...initialSkill,
        title,
        path,
      };
      const baseSession = createLargeSession(`claude-skill-catalog-${field}-refresh`);
      const session: AgentChatTranscriptSession = {
        ...baseSession,
        runtimeKind: "claude",
        messages: createSessionMessagesState(
          baseSession.externalSessionId,
          [
            buildMessage("user", "/review", {
              id: "skill-request",
              meta: { kind: "user", state: "read", parts: [{ kind: "text", text: "/review" }] },
            }),
            ...baseSession.messages.items,
          ],
          1,
        ),
      };
      const harness = await mountHarness({
        session: withClaudeSkillMentions(session, [initialSkill]),
        showThinkingMessages: true,
      });
      try {
        await flushTranscriptDerivation(() => harness.getLatest().hasCurrentRowsForActiveSession, {
          timeoutMs: 1_000,
        });
        expect(harness.getLatest().transcriptState.rows[0]).toMatchObject({
          kind: "message",
          message: {
            meta: {
              parts: [
                { kind: "text", text: "/review" },
                { kind: "skill_mention", skill: initialSkill },
              ],
            },
          },
        });

        await harness.update({
          session: withClaudeSkillMentions(session, [updatedSkill]),
          showThinkingMessages: true,
        });
        await flushTranscriptDerivation(() => harness.getLatest().hasCurrentRowsForActiveSession, {
          timeoutMs: 1_000,
        });

        expect(harness.getLatest().transcriptState.rows[0]).toMatchObject({
          kind: "message",
          message: {
            meta: {
              parts: [
                { kind: "text", text: "/review" },
                { kind: "skill_mention", skill: updatedSkill },
              ],
            },
          },
        });
      } finally {
        await harness.unmount();
      }
    },
  );

  test("does not use stale prefix metadata for a shrinking assistant replacement", async () => {
    const firstUserMessage = buildMessage("user", "Attached context", {
      id: "user-with-attachment",
      meta: {
        kind: "user",
        state: "read",
        parts: [
          {
            kind: "attachment",
            attachment: {
              id: "attachment-1",
              kind: "pdf",
              mime: "text/plain",
              name: "context.txt",
              path: "/tmp/context.txt",
            },
          },
        ],
      },
    });
    const previousMessages = [
      firstUserMessage,
      ...Array.from({ length: 499 }, (_, index) =>
        buildMessage("assistant", `Previous ${index + 1}`, {
          id: `assistant-${index + 1}`,
          meta: { kind: "assistant", isFinal: false },
        }),
      ),
    ];
    const session = buildSession({
      externalSessionId: "session-shrink-assistant-replacement",
      messages: createSessionMessagesState(
        "session-shrink-assistant-replacement",
        previousMessages,
        1,
      ),
    });
    const harness = await mountHarness({
      session,
      showThinkingMessages: true,
    });
    await flushTranscriptDerivation(() => harness.getLatest().hasCurrentRowsForActiveSession, {
      timeoutMs: 1_000,
    });
    expect(harness.getLatest().transcriptState.hasAttachmentMessages).toBe(true);
    expect(harness.getLatest().transcriptState.lastUserMessageKey).toBe(
      harness
        .getLatest()
        .transcriptState.rows.find((row) => row.kind === "message" && row.message.role === "user")
        ?.key ?? null,
    );

    const nextMessages = Array.from({ length: 50 }, (_, index) =>
      buildMessage("assistant", `Current ${index + 1}`, {
        id: `current-assistant-${index + 1}`,
        meta: { kind: "assistant", isFinal: false },
      }),
    );
    await harness.update({
      session: buildSession({
        ...session,
        messages: createSessionMessagesState(
          "session-shrink-assistant-replacement",
          nextMessages,
          2,
        ),
      }),
      showThinkingMessages: true,
    });
    await flushTranscriptDerivation(() => harness.getLatest().hasCurrentRowsForActiveSession, {
      timeoutMs: 1_000,
    });

    const latest = harness.getLatest();
    expect(latest.hasCurrentRowsForActiveSession).toBe(true);
    expect(latest.transcriptState.hasAttachmentMessages).toBe(false);
    expect(latest.transcriptState.lastUserMessageKey).toBeNull();
    expect(latest.transcriptState.rows).toHaveLength(50);
    await harness.unmount();
  });

  test("keeps active-session rows visible while a non-tail transcript revision is deriving", async () => {
    const messages = Array.from({ length: 500 }, (_, index) =>
      buildMessage("user", `Message ${index + 1}`, { id: `message-${index + 1}` }),
    );
    const session = buildSession({
      externalSessionId: "session-active-update",
      messages: createSessionMessagesState("session-active-update", messages, 1),
    });
    const observedStates: HookResult[] = [];
    const Probe = (props: HarnessProps) => {
      observedStates.push(useAgentChatTranscriptModel(props));
      return null;
    };
    const rendered = render(createElement(Probe, { session, showThinkingMessages: true }));
    await flushTranscriptDerivation(
      () => Boolean(observedStates.at(-1)?.hasCurrentRowsForActiveSession),
      { timeoutMs: 1_000 },
    );
    const resolvedRows = observedStates.at(-1)?.transcriptState.rows;

    const observationsBeforeUpdate = observedStates.length;
    rendered.rerender(
      createElement(Probe, {
        session: buildSession({
          ...session,
          messages: createSessionMessagesState(
            "session-active-update",
            [
              buildMessage("user", "Changed first message", { id: "message-1" }),
              ...messages.slice(1),
            ],
            2,
          ),
        }),
        showThinkingMessages: true,
      }),
    );

    expect(observedStates[observationsBeforeUpdate]?.transcriptState.rows).toBe(resolvedRows);
    expect(observedStates[observationsBeforeUpdate]?.isTranscriptModelPending).toBe(true);
    rendered.unmount();
  });

  test("falls back to full derivation for earlier change plus assistant tail edit", async () => {
    const messages = Array.from({ length: 500 }, (_, index) => {
      if (index === 499) {
        return buildMessage("assistant", "Streaming", {
          id: "assistant-tail",
          meta: { kind: "assistant", isFinal: false },
        });
      }
      return buildMessage(index % 2 === 0 ? "user" : "assistant", `Message ${index + 1}`, {
        id: `message-${index + 1}`,
      });
    });
    const session = buildSession({
      externalSessionId: "session-earlier-change-tail-edit",
      messages: createSessionMessagesState("session-earlier-change-tail-edit", messages, 1),
    });
    const observedStates: HookResult[] = [];
    const Probe = (props: HarnessProps) => {
      observedStates.push(useAgentChatTranscriptModel(props));
      return null;
    };
    const rendered = render(createElement(Probe, { session, showThinkingMessages: true }));
    await flushTranscriptDerivation(
      () => Boolean(observedStates.at(-1)?.hasCurrentRowsForActiveSession),
      { timeoutMs: 1_000 },
    );
    const resolvedRows = observedStates.at(-1)?.transcriptState.rows;

    const nextMessages = messages.slice();
    nextMessages[10] = buildMessage("user", "Earlier changed", { id: "message-11" });
    nextMessages[499] = buildMessage("assistant", "Tail edited", {
      id: "assistant-tail",
      meta: { kind: "assistant", isFinal: false },
    });
    const observationsBeforeUpdate = observedStates.length;
    rendered.rerender(
      createElement(Probe, {
        session: buildSession({
          ...session,
          messages: createSessionMessagesState("session-earlier-change-tail-edit", nextMessages, 2),
        }),
        showThinkingMessages: true,
      }),
    );

    expect(observedStates[observationsBeforeUpdate]?.transcriptState.rows).toBe(resolvedRows);
    expect(observedStates[observationsBeforeUpdate]?.isTranscriptModelPending).toBe(true);

    await flushTranscriptDerivation(
      () => Boolean(observedStates.at(-1)?.hasCurrentRowsForActiveSession),
      { timeoutMs: 1_000 },
    );
    expect(
      observedStates
        .at(-1)
        ?.transcriptState.rows.some(
          (row) => row.kind === "message" && row.message.content === "Tail edited",
        ),
    ).toBe(true);
    expect(
      observedStates
        .at(-1)
        ?.transcriptState.rows.some(
          (row) => row.kind === "message" && row.message.content === "Earlier changed",
        ),
    ).toBe(true);
    rendered.unmount();
  });

  test("reuses cached rows when switching back to an equivalent SessionMessagesState", async () => {
    const messages = Array.from({ length: 500 }, (_, index) =>
      buildMessage(index % 2 === 0 ? "user" : "assistant", `Message ${index + 1}`, {
        id: `message-${index + 1}`,
      }),
    );
    const firstSession = buildSession({
      externalSessionId: "session-cache-reuse",
      messages: createSessionMessagesState("session-cache-reuse", messages, 1),
    });
    const secondSession = createLargeSession("session-cache-reuse-other");
    const harness = await mountHarness({
      session: firstSession,
      showThinkingMessages: true,
    });
    await flushTranscriptDerivation(() => harness.getLatest().hasCurrentRowsForActiveSession, {
      timeoutMs: 1_000,
    });
    const cachedRows = harness.getLatest().transcriptState.rows;

    await harness.update({
      session: secondSession,
      showThinkingMessages: true,
    });
    await flushTranscriptDerivation(() => harness.getLatest().hasCurrentRowsForActiveSession, {
      timeoutMs: 1_000,
    });
    await harness.update({
      session: buildSession({
        ...firstSession,
        messages: createSessionMessagesState("session-cache-reuse", messages, 1),
      }),
      showThinkingMessages: true,
    });

    expect(harness.getLatest().transcriptState.rows).toBe(cachedRows);
    expect(harness.getLatest().hasCurrentRowsForActiveSession).toBe(true);
    await harness.unmount();
  });

  test("shows cached rows on the first render when switching back to an unchanged idle session", async () => {
    const firstMessages = Array.from({ length: 500 }, (_, index) =>
      buildMessage(index % 2 === 0 ? "user" : "assistant", `First ${index + 1}`, {
        id: `first-message-${index + 1}`,
      }),
    );
    const firstSession = buildSession({
      externalSessionId: "session-cache-visible-a",
      status: "idle",
      messages: createSessionMessagesState("session-cache-visible-a", firstMessages, 1),
    });
    const secondSession = createLargeSession("session-cache-visible-b");
    const observedStates: HookResult[] = [];
    const Probe = (props: HarnessProps) => {
      observedStates.push(useAgentChatTranscriptModel(props));
      return null;
    };

    const rendered = render(
      createElement(Probe, {
        session: firstSession,
        showThinkingMessages: true,
      }),
    );

    await flushTranscriptDerivation(
      () => Boolean(observedStates.at(-1)?.hasCurrentRowsForActiveSession),
      { timeoutMs: 1_000 },
    );
    const cachedRows = observedStates.at(-1)?.transcriptState.rows;
    expect(cachedRows?.length).toBeGreaterThan(0);

    rendered.rerender(
      createElement(Probe, {
        session: secondSession,
        showThinkingMessages: true,
      }),
    );
    await flushTranscriptDerivation(
      () => Boolean(observedStates.at(-1)?.hasCurrentRowsForActiveSession),
      { timeoutMs: 1_000 },
    );

    const observationsBeforeSwitchBack = observedStates.length;
    rendered.rerender(
      createElement(Probe, {
        session: buildSession({
          ...firstSession,
          messages: createSessionMessagesState("session-cache-visible-a", firstMessages, 1),
        }),
        showThinkingMessages: true,
      }),
    );

    const firstRenderAfterSwitchBack = observedStates[observationsBeforeSwitchBack];
    expect(firstRenderAfterSwitchBack?.transcriptState.rows).toBe(cachedRows);
    expect(firstRenderAfterSwitchBack?.isTranscriptModelMissing).toBe(false);

    rendered.unmount();
  });

  test.each([
    "append",
    "reorder",
    "replace-tail",
    "latest-revision",
    "claude-skills",
    "in-flight",
    "deselect-pending",
  ] as const)(
    "shows current rows on the first render after an inactive session receives a %s update",
    async (updateKind) => {
      const initialTranscript = createLargeSession("session-background-a");
      const skills: AgentSkillReference[] =
        updateKind === "claude-skills"
          ? [{ id: "review", name: "review", path: "/skills/review" }]
          : [];
      const firstSession = createAgentSessionFixture({
        ...initialTranscript,
        runtimeKind: updateKind === "claude-skills" ? "claude" : "opencode",
        status: "idle",
        historyLoadState: "loaded",
      });
      const secondSession = createAgentSessionFixture({
        externalSessionId: "session-background-b",
        status: "idle",
        historyLoadState: "loaded",
      });
      const store = createAgentSessionsStore("/repo");
      store.replaceSession(firstSession);
      store.replaceSession(secondSession);
      const observedStates: HookResult[] = [];
      const Probe = ({ identity }: { identity: AgentChatTranscriptSession }) => {
        const liveSession = useSyncExternalStore(store.subscribe, () =>
          store.getSessionSnapshot(identity),
        );
        const transcriptSession = liveSession ? toAgentChatTranscriptSession(liveSession) : null;
        observedStates.push(
          useAgentChatTranscriptModel({
            session: transcriptSession
              ? { ...withClaudeSkillMentions(transcriptSession, skills), skillReferences: skills }
              : null,
            showThinkingMessages: true,
          }),
        );
        return null;
      };
      const view = (identity: AgentChatTranscriptSession) =>
        createElement(
          AgentSessionsContext.Provider,
          { value: store },
          createElement(AgentChatTranscriptCacheProvider, {
            children: createElement(Probe, { identity }),
          }),
        );
      const firstIdentity = toAgentChatTranscriptSession(firstSession);
      // The keeper gathers live changes for a delay, so fake timers run it at once.
      jest.useFakeTimers();
      const rendered = render(view(firstIdentity));
      try {
        await runTimers();
        expect(observedStates.at(-1)?.hasCurrentRowsForActiveSession).toBe(true);
        if (updateKind !== "deselect-pending") {
          rendered.rerender(view(toAgentChatTranscriptSession(secondSession)));
          await runTimers();
          expect(observedStates.at(-1)?.hasCurrentRowsForActiveSession).toBe(true);
        }

        const newMessage =
          updateKind === "claude-skills"
            ? buildMessage("user", "/review", {
                id: "background-new",
                meta: { kind: "user", state: "read", parts: [{ kind: "text", text: "/review" }] },
              })
            : buildMessage("assistant", "Received while inactive", {
                id: updateKind === "replace-tail" ? "assistant-249" : "background-new",
              });
        let nextMessages = [...firstSession.messages.items, newMessage];
        if (updateKind === "replace-tail") {
          nextMessages = [...firstSession.messages.items.slice(0, -1), newMessage];
        } else if (
          updateKind === "reorder" ||
          updateKind === "in-flight" ||
          updateKind === "deselect-pending"
        ) {
          nextMessages = [newMessage, ...firstSession.messages.items.toReversed()];
        }
        act(() => {
          if (updateKind === "latest-revision") {
            store.replaceSession({
              ...firstSession,
              messages: createSessionMessagesState(
                firstSession.externalSessionId,
                firstSession.messages.items.toReversed(),
                2,
              ),
            });
          }
          store.replaceSession({
            ...firstSession,
            messages: createSessionMessagesState(
              firstSession.externalSessionId,
              nextMessages,
              updateKind === "latest-revision" ? 3 : 2,
            ),
          });
        });
        if (updateKind === "deselect-pending") {
          expect(observedStates.at(-1)?.hasCurrentRowsForActiveSession).toBe(false);
          rendered.rerender(view(toAgentChatTranscriptSession(secondSession)));
        }
        if (updateKind !== "in-flight") {
          await runTimers();
        }

        const observationsBeforeSwitchBack = observedStates.length;
        rendered.rerender(view(firstIdentity));
        const firstRender = observedStates[observationsBeforeSwitchBack];
        if (updateKind === "in-flight") {
          expect(firstRender?.transcriptState.rows).toEqual([]);
          expect(firstRender?.isTranscriptModelMissing).toBe(true);
          await runTimers();
          expect(observedStates.at(-1)?.hasCurrentRowsForActiveSession).toBe(true);
        } else {
          expect(firstRender?.hasCurrentRowsForActiveSession).toBe(true);
        }
        const visibleState = updateKind === "in-flight" ? observedStates.at(-1) : firstRender;
        expect(
          visibleState?.transcriptState.rows.flatMap((row) =>
            row.kind === "message" ? [[row.message.id, row.message.content]] : [],
          ),
        ).toEqual(nextMessages.map((message) => [message.id, message.content]));
        if (updateKind === "claude-skills") {
          const skillMessage = visibleState?.transcriptState.rows.find(
            (row) => row.kind === "message" && row.message.id === "background-new",
          );
          expect(skillMessage?.kind === "message" ? skillMessage.message.meta : null).toMatchObject(
            {
              kind: "user",
              parts: [
                { kind: "text", text: "/review" },
                { kind: "skill_mention", skill: skills[0] },
              ],
            },
          );
        }
      } finally {
        rendered.unmount();
        jest.useRealTimers();
      }
    },
  );

  test("keeps cached rows visible when the restored session changes before derivation runs", async () => {
    const firstMessages = Array.from({ length: 500 }, (_, index) =>
      buildMessage(index % 2 === 0 ? "user" : "assistant", `First ${index + 1}`, {
        id: `first-message-${index + 1}`,
      }),
    );
    const firstSession = buildSession({
      externalSessionId: "session-cache-revision-a",
      status: "idle",
      messages: createSessionMessagesState("session-cache-revision-a", firstMessages, 1),
    });
    const secondSession = createLargeSession("session-cache-revision-b");
    const observedStates: HookResult[] = [];
    const Probe = (props: HarnessProps) => {
      observedStates.push(useAgentChatTranscriptModel(props));
      return null;
    };
    const rendered = render(
      createElement(Probe, { session: firstSession, showThinkingMessages: true }),
    );
    await flushTranscriptDerivation(
      () => Boolean(observedStates.at(-1)?.hasCurrentRowsForActiveSession),
      { timeoutMs: 1_000 },
    );
    const cachedRows = observedStates.at(-1)?.transcriptState.rows;

    rendered.rerender(createElement(Probe, { session: secondSession, showThinkingMessages: true }));
    await flushTranscriptDerivation(
      () => Boolean(observedStates.at(-1)?.hasCurrentRowsForActiveSession),
      { timeoutMs: 1_000 },
    );

    const restoredSession = buildSession({
      ...firstSession,
      messages: createSessionMessagesState("session-cache-revision-a", firstMessages, 1),
    });
    rendered.rerender(
      createElement(Probe, { session: restoredSession, showThinkingMessages: true }),
    );
    const revisedSession = buildSession({
      ...restoredSession,
      messages: createSessionMessagesState(
        "session-cache-revision-a",
        [
          buildMessage("user", "Changed first message", { id: "first-message-1" }),
          ...firstMessages.slice(1),
        ],
        2,
      ),
    });
    rendered.rerender(
      createElement(Probe, { session: revisedSession, showThinkingMessages: true }),
    );

    const firstRevisedRender = observedStates.at(-1);
    expect(firstRevisedRender?.transcriptState.rows).toBe(cachedRows);
    expect(firstRevisedRender?.isTranscriptModelMissing).toBe(false);
    expect(firstRevisedRender?.isTranscriptModelPending).toBe(true);

    await flushTranscriptDerivation(
      () => Boolean(observedStates.at(-1)?.hasCurrentRowsForActiveSession),
      { timeoutMs: 1_000 },
    );
    expect(
      observedStates
        .at(-1)
        ?.transcriptState.rows.some(
          (row) => row.kind === "message" && row.message.content === "Changed first message",
        ),
    ).toBe(true);

    rendered.unmount();
  });

  test("updates rows when the session receives a new message state", async () => {
    const session = buildSession({
      externalSessionId: "session-state-replacement",
      messages: createSessionMessagesState("session-state-replacement", [
        buildMessage("assistant", "Before", { id: "assistant-1" }),
      ]),
    });
    const harness = await mountHarness({
      session,
      showThinkingMessages: true,
    });
    expect(harness.getLatest().transcriptState.rows[1]?.kind).toBe("message");

    await harness.update({
      session: buildSession({
        ...session,
        messages: createSessionMessagesState(
          "session-state-replacement",
          [buildMessage("assistant", "After", { id: "assistant-1" })],
          session.messages.version + 1,
        ),
      }),
      showThinkingMessages: true,
    });
    await flushTranscriptDerivation(() => harness.getLatest().hasCurrentRowsForActiveSession, {
      timeoutMs: 1_000,
    });

    const messageRow = harness
      .getLatest()
      .transcriptState.rows.find((row) => row.kind === "message");
    expect(messageRow?.kind === "message" ? messageRow.message.content : null).toBe("After");
    await harness.unmount();
  });

  test("preserves cached runtime history when unrelated live store updates arrive", async () => {
    const liveTranscript = createLargeSession("session-runtime-history");
    const liveSession = createAgentSessionFixture({
      ...liveTranscript,
      historyLoadState: "loaded",
    });
    const queryTranscript = {
      ...liveTranscript,
      messages: createSessionMessagesState(
        liveTranscript.externalSessionId,
        [
          buildMessage("user", "Only available in queried history", { id: "history-only" }),
          ...liveTranscript.messages.items,
        ],
        2,
      ),
    };
    const otherSession = createAgentSessionFixture({ externalSessionId: "other-session" });
    const store = createAgentSessionsStore("/repo");
    store.replaceSession(liveSession);
    store.replaceSession(otherSession);
    const observedStates: HookResult[] = [];
    const Probe = (props: HarnessProps) => {
      observedStates.push(useAgentChatTranscriptModel(props));
      return null;
    };
    const view = (session: AgentChatTranscriptSession) =>
      createElement(
        AgentSessionsContext.Provider,
        { value: store },
        createElement(Probe, { session, showThinkingMessages: true }),
      );
    const rendered = render(view(queryTranscript));
    try {
      await flushTranscriptDerivation(
        () => Boolean(observedStates.at(-1)?.hasCurrentRowsForActiveSession),
        { timeoutMs: 1_000 },
      );
      const queryRows = observedStates.at(-1)?.transcriptState.rows;
      rendered.rerender(view(toAgentChatTranscriptSession(otherSession)));
      await flushTranscriptDerivation(
        () => Boolean(observedStates.at(-1)?.hasCurrentRowsForActiveSession),
        { timeoutMs: 1_000 },
      );
      act(() => store.replaceSession({ ...otherSession, title: "Unrelated title update" }));
      await animationFrameDriver.flushTimers(20);
      const observationsBeforeReturn = observedStates.length;
      rendered.rerender(view(queryTranscript));
      expect(observedStates[observationsBeforeReturn]?.transcriptState.rows).toBe(queryRows);
    } finally {
      rendered.unmount();
    }
  });

  test("prepends earlier history pages synchronously without pending derivation", async () => {
    const baseSession = createLargeSession("session-prepend-sync");
    const harness = await mountHarness({
      session: baseSession,
      showThinkingMessages: true,
    });
    try {
      await flushTranscriptDerivation(() => harness.getLatest().hasCurrentRowsForActiveSession, {
        timeoutMs: 1_000,
      });
      const initialRows = harness.getLatest().transcriptState.rows;
      expect(initialRows.length).toBeGreaterThan(100);

      const earlierMessages = Array.from({ length: 120 }, (_, index) =>
        buildMessage(index % 2 === 0 ? "user" : "assistant", `Earlier ${index}`, {
          id: `earlier-${index}`,
        }),
      );
      await harness.update({
        session: {
          ...baseSession,
          messages: createSessionMessagesState(
            baseSession.externalSessionId,
            [...earlierMessages, ...baseSession.messages.items],
            2,
          ),
        },
        showThinkingMessages: true,
      });

      // Must be current on the same commit without falling back to chunked derivation.
      const afterPrepend = harness.getLatest();
      expect(afterPrepend.hasCurrentRowsForActiveSession).toBe(true);
      expect(afterPrepend.isTranscriptModelPending).toBe(false);
      expect(afterPrepend.transcriptState.rows.length).toBeGreaterThan(initialRows.length);
      const tailOffset = afterPrepend.transcriptState.rows.length - initialRows.length;
      expect(afterPrepend.transcriptState.rows[tailOffset]).toBe(initialRows[0]);
      expect(afterPrepend.transcriptState.rows.at(-1)).toBe(initialRows.at(-1));
    } finally {
      await harness.unmount();
    }
  });
});
