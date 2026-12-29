import { describe, expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { QueryProvider } from "@/test-utils/query-provider";
import { createChatSettingsFixture } from "@/test-utils/shared-test-fixtures";
import { AgentChatSurface } from "./agent-chat";
import { buildModel as buildComposer } from "./agent-chat-composer-test-helpers";
import {
  buildBaseModel,
  buildEmptyTranscript,
  buildSessionTranscript,
  buildTodoItem,
  completeThreadModel,
} from "./agent-chat-test-fixtures";
import { buildSession } from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";

const renderToStaticMarkup = (element: ReactElement): string =>
  renderMarkup(createElement(QueryProvider, null, element));

const buildModel = () => ({
  chatSettings: createChatSettingsFixture(),
  thread: completeThreadModel({
    ...buildBaseModel(),
    transcript: buildSessionTranscript(buildSession({ status: "running" })),
    isSessionWorking: true,
  }),
  composer: buildComposer(),
});

describe("AgentChatSurface", () => {
  test("renders thread and composer sections", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatSurface, {
        model: buildModel(),
      }),
    );

    expect(html).toContain("Initial response");
    expect(html).toContain("Send message");
  });

  test("hides the composer when the surface has no composer model", () => {
    const interactiveModel = buildModel();
    const html = renderToStaticMarkup(
      createElement(AgentChatSurface, {
        model: {
          chatSettings: interactiveModel.chatSettings,
          thread: {
            ...interactiveModel.thread,
            isInteractionEnabled: false,
            canSubmitQuestionAnswers: false,
            canReplyToApprovals: false,
          },
        },
      }),
    );

    expect(html).toContain("Initial response");
    expect(html).not.toContain("Send message");
  });

  test("renders the caller empty state when only transcript routing metadata remains", () => {
    const model = buildModel();
    const { transcript, ...threadFields } = model.thread;
    expect(transcript.target).not.toBeNull();

    const html = renderToStaticMarkup(
      createElement(AgentChatSurface, {
        model: {
          ...model,
          thread: completeThreadModel({
            ...threadFields,
            transcript: buildEmptyTranscript({ target: transcript.target }),
          }),
        },
      }),
    );

    expect(html).toContain("Send a message to start a new session automatically.");
    expect(html).toContain("Send message");
  });

  test("renders the todo stack immediately above the composer", () => {
    const model = buildModel();
    const html = renderToStaticMarkup(
      createElement(AgentChatSurface, {
        model: {
          ...model,
          thread: completeThreadModel({
            ...model.thread,
            transcript: buildSessionTranscript(
              buildSession({
                status: "idle",
              }),
            ),
            todos: [buildTodoItem({ content: "Keep todo anchored", status: "in_progress" })],
            sessionAccentColor: "#123456",
          }),
        },
      }),
    );

    expect(html).toContain("agent-chat-bottom-stack");
    expect(html).toContain("Keep todo anchored");
    expect(html).toContain("border-left-color:#123456");
    expect(html.indexOf("agent-chat-bottom-stack")).toBeLessThan(html.indexOf("<form"));
  });

  test("renders session auxiliary errors in the bottom stack above the composer", () => {
    const model = buildModel();
    const html = renderToStaticMarkup(
      createElement(AgentChatSurface, {
        model: {
          ...model,
          thread: completeThreadModel({
            ...model.thread,
            transcript: buildSessionTranscript(
              buildSession({
                status: "idle",
              }),
            ),
            todos: [buildTodoItem({ content: "Keep todo anchored", status: "in_progress" })],
            sessionAuxiliaryError: "todos unavailable",
          }),
        },
      }),
    );

    expect(html).toContain("todos unavailable");
    expect(html.indexOf("todos unavailable")).toBeLessThan(html.indexOf("<form"));
  });
});
