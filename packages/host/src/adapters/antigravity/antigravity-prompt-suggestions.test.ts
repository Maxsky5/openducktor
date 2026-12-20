import { describe, expect, test } from "bun:test";
import { type ContentBlock, methods, type SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { AgentSessionScope } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { selectAntigravityPromptSuggestion } from "./antigravity-prompt-suggestion";
import { createConnectedController } from "./antigravity-test-agent.test-support";

type Harness = Awaited<ReturnType<typeof createConnectedController>>;

const scope: AgentSessionScope = {
  kind: "workflow",
  workspaceId: "workspace-1",
  taskId: "task-1",
  role: "build",
};

const startSession = async (harness: Harness) => {
  const summary = await harness.controller.startSession({
    runnerId: TEST_RUNNER_ID,
    workspaceId: "workspace-1",
    workingDirectory: "/repo/worktree",
    sessionScope: scope,
    systemPrompt: "Build the task.",
  });
  return {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "workspace-1",
    runtimeKind: "antigravity" as const,
    workingDirectory: "/repo/worktree",
    externalSessionId: summary.externalSessionId,
  };
};

const suggestions = (...texts: string[]): SessionUpdate => ({
  sessionUpdate: "prompt_suggestions_update",
  suggestions: texts.map((text) => ({ prompt: [{ type: "text", text }] })),
});

const predictions = (harness: Harness) =>
  harness.changes.flatMap((change) =>
    change.composerPrediction ? [change.composerPrediction.text] : [],
  );

/** Runs the pending callbacks. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("Antigravity prompt suggestions", () => {
  test("reports a suggestion of an open prompt with the turn end, and a later one at once", async () => {
    const harness = await createConnectedController();
    const ref = await startSession(harness);
    const sent = harness.controller.sendUserMessage({
      ...ref,
      parts: [{ kind: "text", text: "Fix the bug" }],
      delivery: "new_turn",
    });
    const prompt = await harness.fake.waitForPrompts(1);
    await sent;
    const notify = (update: SessionUpdate) =>
      prompt.client.notify(methods.client.session.update, {
        sessionId: ref.externalSessionId,
        update,
      });

    await notify(suggestions("Run the tests"));
    await notify(suggestions("Review the diff", "Run the tests"));
    await settle();
    expect(predictions(harness)).toEqual([]);

    prompt.respond({ stopReason: "end_turn" });
    await settle();
    const turnEnd = harness.changes.find((change) =>
      change.events.some((event) => event.type === "session_idle"),
    );
    expect(turnEnd?.composerPrediction).toEqual({ ref, text: "Review the diff" });

    await notify(suggestions());
    await settle();
    expect(predictions(harness)).toEqual(["Review the diff", null]);
    expect(harness.changes.at(-1)?.events).toEqual([]);
  });

  test("ignores suggestions in the replay of a reopened session", async () => {
    const harness = await createConnectedController();
    const ref = await startSession(harness);
    await harness.controller.releaseSession(ref);
    harness.fake.replays.set(ref.externalSessionId, [
      { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Hello" } },
      suggestions("Run the tests"),
    ]);

    await harness.controller.reattachSession({ ...ref, sessionScope: scope });
    await settle();

    expect(predictions(harness)).toEqual([]);
  });
});

describe("Antigravity prompt suggestion", () => {
  const text = (value: string): ContentBlock => ({ type: "text", text: value });
  const link: ContentBlock = { type: "resource_link", uri: "file:///repo/a.ts", name: "a.ts" };

  test.each([
    { name: "an empty list withdraws", prompts: [], expected: null },
    { name: "one text block", prompts: [[text("Run the tests")]], expected: "Run the tests" },
    {
      name: "the text blocks of one suggestion join",
      prompts: [[text("Run "), text("the tests")]],
      expected: "Run the tests",
    },
    {
      name: "a suggestion with a resource link gives way to the next one",
      prompts: [[text("Open "), link], [text("Review the diff")]],
      expected: "Review the diff",
    },
    { name: "no text-only suggestion gives none", prompts: [[link]], expected: null },
  ])("$name", ({ prompts, expected }) => {
    expect(
      selectAntigravityPromptSuggestion({
        sessionUpdate: "prompt_suggestions_update",
        suggestions: prompts.map((prompt) => ({ prompt: [...prompt] })),
      }),
    ).toBe(expected);
  });
});
