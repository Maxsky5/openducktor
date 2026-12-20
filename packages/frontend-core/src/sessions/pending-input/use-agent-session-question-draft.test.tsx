import "../../test-support/dom-environment";
import { enableReactActEnvironment } from "../../test-support/react-act-environment";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHookHarness as createSharedHookHarness } from "../../test-support/react-hook-harness";
import type { AgentQuestionRequest } from "../../types/agent-orchestrator";
import { QUESTION_SUMMARY_TAB_ID, useQuestionDraft } from "./use-agent-session-question-draft";

enableReactActEnvironment();

const originalConsoleError = console.error;

type QuestionOverride = Partial<AgentQuestionRequest["questions"][number]>;

const baseQuestion = (
  overrides: QuestionOverride = {},
): AgentQuestionRequest["questions"][number] => ({
  header: "Primary question",
  question: "Pick one option",
  options: [
    { label: "Frontend", description: "UI work" },
    { label: "Backend", description: "API work" },
  ],
  multiple: false,
  custom: true,
  ...overrides,
});

const buildRequest = (overrides: Partial<AgentQuestionRequest> = {}): AgentQuestionRequest => ({
  requestId: "request-1",
  questions: [baseQuestion()],
  ...overrides,
});

const createHookHarness = (initialRequest: AgentQuestionRequest) => {
  return createSharedHookHarness(
    ({ request }: { request: AgentQuestionRequest }) => useQuestionDraft({ request }),
    { request: initialRequest },
  );
};

describe("useQuestionDraft", () => {
  beforeEach(() => {
    console.error = (...args: unknown[]): void => {
      originalConsoleError(...args);
    };
  });

  afterEach(() => {
    console.error = originalConsoleError;
  });

  test("tracks completion and builds answers for selected options", async () => {
    const harness = createHookHarness(buildRequest());
    await harness.mount();

    expect(harness.getLatest().answeredCount).toBe(0);
    expect(harness.getLatest().isComplete).toBe(false);

    await harness.run((state) => {
      state.selectOption(0, "Frontend");
    });

    const latest = harness.getLatest();
    expect(latest.answeredCount).toBe(1);
    expect(latest.isComplete).toBe(true);
    expect(latest.buildAnswers()).toEqual([["Frontend"]]);

    await harness.unmount();
  });

  test("keeps an unsent answer only for the same live request when switching panels", async () => {
    const request = buildRequest();
    const first = createHookHarness(request);
    await first.mount();
    await first.run((state) => state.updateFreeText(0, "Review the layout"));
    await first.unmount();

    const other = createHookHarness(buildRequest());
    await other.mount();
    expect(other.getLatest().answeredCount).toBe(0);
    await other.unmount();

    const reopened = createHookHarness(request);
    await reopened.mount();
    expect(reopened.getLatest().buildAnswers()).toEqual([["Review the layout"]]);
    await reopened.run((state) => state.resetDraft());
    await reopened.unmount();
    const reset = createHookHarness(request);
    await reset.mount();
    expect(reset.getLatest().answeredCount).toBe(0);
    await reset.unmount();
  });

  test("discards the whole draft on unmount if any question is private", async () => {
    const request = buildRequest({ questions: [baseQuestion(), baseQuestion({ secret: true })] });
    const first = createHookHarness(request);
    await first.mount();
    await first.run((state) => state.selectOption(0, "Backend"));
    await first.run((state) => state.updateFreeText(1, "Sensitive input"));
    await first.unmount();

    const reopened = createHookHarness(request);
    await reopened.mount();
    expect(reopened.getLatest().answeredCount).toBe(0);
    await reopened.unmount();
  });

  test("counts an optional question as answered only after the user answers it", async () => {
    const harness = createHookHarness(
      buildRequest({ questions: [baseQuestion({ required: false })] }),
    );
    await harness.mount();

    expect(harness.getLatest().answeredCount).toBe(0);
    expect(harness.getLatest().isComplete).toBe(true);

    await harness.run((state) => {
      state.selectOption(0, "Backend");
    });

    expect(harness.getLatest().answeredCount).toBe(1);

    await harness.unmount();
  });

  test("auto advances single-choice flow to summary for multi-question requests", async () => {
    const request = buildRequest({
      questions: [
        baseQuestion({
          header: "Question 1",
          options: [{ label: "One", description: "first" }],
        }),
        baseQuestion({
          header: "Question 2",
          options: [{ label: "Two", description: "second" }],
        }),
      ],
    });
    const harness = createHookHarness(request);
    await harness.mount();

    expect(harness.getLatest().activeTabId).toBe("0");

    await harness.run((state) => {
      state.selectOption(0, "One");
    });
    expect(harness.getLatest().activeTabId).toBe("1");

    await harness.run((state) => {
      state.selectOption(1, "Two");
    });
    expect(harness.getLatest().activeTabId).toBe(QUESTION_SUMMARY_TAB_ID);

    await harness.unmount();
  });

  test("free-text mode overrides single-choice selection", async () => {
    const harness = createHookHarness(buildRequest());
    await harness.mount();

    await harness.run((state) => {
      state.selectOption(0, "Frontend");
    });

    await harness.run((state) => {
      state.toggleFreeText(0);
      state.updateFreeText(0, "Design system updates");
    });

    const latest = harness.getLatest();
    expect(latest.normalizedDraft[0]?.selectedOptionValues).toEqual([]);
    expect(latest.normalizedDraft[0]?.useFreeText).toBe(true);
    expect(latest.buildAnswers()).toEqual([["Design system updates"]]);

    await harness.unmount();
  });

  test("preserves free-text changes when option selection is batched in same update", async () => {
    const harness = createHookHarness(
      buildRequest({
        questions: [
          baseQuestion({
            multiple: true,
            options: [
              { label: "A", description: "first" },
              { label: "B", description: "second" },
            ],
          }),
        ],
      }),
    );
    await harness.mount();

    await harness.run((state) => {
      state.toggleFreeText(0);
      state.updateFreeText(0, "Keep this note");
      state.selectOption(0, "A");
    });

    const latest = harness.getLatest();
    expect(latest.normalizedDraft[0]?.freeText).toBe("Keep this note");
    expect(latest.normalizedDraft[0]?.selectedOptionValues).toEqual(["A"]);
    expect(latest.buildAnswers()).toEqual([["A", "Keep this note"]]);

    await harness.unmount();
  });

  test("merges multi-select options when selections happen in one batch", async () => {
    const harness = createHookHarness(
      buildRequest({
        questions: [
          baseQuestion({
            multiple: true,
            options: [
              { label: "A", description: "first" },
              { label: "B", description: "second" },
            ],
          }),
        ],
      }),
    );
    await harness.mount();

    await harness.run((state) => {
      state.selectOption(0, "A");
      state.selectOption(0, "B");
    });

    expect(harness.getLatest().normalizedDraft[0]?.selectedOptionValues).toEqual(["A", "B"]);

    await harness.unmount();
  });

  test("keeps active tab, answers, and free text when the request is re-projected", async () => {
    const request = buildRequest({
      questions: [baseQuestion({ header: "Question 1" }), baseQuestion({ header: "Question 2" })],
    });
    const harness = createHookHarness(request);
    await harness.mount();

    await harness.run((state) => {
      state.selectOption(0, "Frontend");
      state.toggleFreeText(1);
      state.updateFreeText(1, "Custom answer");
    });
    expect(harness.getLatest().activeTabId).toBe("1");

    const reProjected = structuredClone(request);
    await harness.update({ request: reProjected });

    const latest = harness.getLatest();
    expect(latest.activeTabId).toBe("1");
    expect(latest.answeredCount).toBe(2);
    expect(latest.isComplete).toBe(true);
    expect(latest.buildAnswers()).toEqual([["Frontend"], ["Custom answer"]]);

    await harness.unmount();
  });

  test("clears submit error when switching tabs", async () => {
    const request = buildRequest({
      questions: [baseQuestion({ header: "Question 1" }), baseQuestion({ header: "Question 2" })],
    });
    const harness = createHookHarness(request);
    await harness.mount();

    await harness.run((state) => {
      state.setSubmitError("Submission failed");
      state.setActiveTabId("1");
    });

    expect(harness.getLatest().activeTabId).toBe("1");
    expect(harness.getLatest().submitError).toBeNull();

    await harness.unmount();
  });
});
