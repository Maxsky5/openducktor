import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  MockResizeObserver,
  mockResizeObserverControllers,
} from "@/test-utils/mock-resize-observer";
import {
  fireEvent,
  render as renderElement,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";

/** The thread reads session directory entries, so it renders under a query client, as in the app. */
const render = (ui: Parameters<typeof renderElement>[0]) =>
  renderElement(ui, { wrapper: QueryProvider });
import { Activity, act, createElement, createRef, Profiler } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { createSessionMessagesState } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";
import {
  createAnimationFrameTestDriver,
  withAnimationFrameTestDriver,
} from "@openducktor/frontend-core/test-support/animation-frame-test-driver";
import { restoreAfterTestBody } from "@/test-utils/restore-after-test-body";
import { createChatSettingsFixture } from "@/test-utils/shared-test-fixtures";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { AGENT_CHAT_ROW_WINDOW_SIZE } from "./agent-chat-row-windows";
import { AgentChatSettingsProvider } from "./agent-chat-settings-context";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import type { AgentChatTranscriptNotice } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import {
  type AgentChatThreadModelInput,
  buildBaseModel,
  buildEmptyTranscript,
  buildSessionTranscript,
  buildTodoItem,
  completeThreadModel,
} from "./agent-chat-test-fixtures";
import {
  buildApprovalRequest,
  buildMessage,
  buildQuestionRequest,
  buildSession,
} from "@openducktor/frontend-core/test-support/agent-chat-transcript-fixtures";
import { createTextSegment } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { AgentChatThread as AgentChatThreadComponent } from "./agent-chat-thread";
import { AgentChatThreads } from "./agent-chat-threads";

// Most tests read the calls of finished runs, so their runs do not fold by themselves.
const DEFAULT_TEST_CHAT_SETTINGS = createChatSettingsFixture({ collapseFinishedToolCalls: false });
const RUNTIME_STARTING_NOTICE: AgentChatTranscriptNotice = {
  kind: "runtime_waiting",
  severity: "loading",
  title: "Runtime is starting",
  description: "Waiting for runtime and MCP health before loading this session.",
};
const SESSION_LOADING_NOTICE: AgentChatTranscriptNotice = {
  kind: "session_loading",
  severity: "loading",
  title: "Loading session",
  description: "Loading the selected conversation.",
};

/** The thread reads session directory entries, so it renders under a query client, as in the app. */
const AgentChatThread = ({ model }: { model: AgentChatThreadModelInput }) =>
  createElement(
    QueryProvider,
    null,
    createElement(
      AgentChatSettingsProvider,
      { value: DEFAULT_TEST_CHAT_SETTINGS },
      createElement(AgentChatThreadComponent, {
        model: completeThreadModel(model),
      }),
    ),
  );

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const buildLongSession = (externalSessionId: string, count = 80) => {
  const messages = Array.from({ length: count }, (_, index) =>
    buildMessage("user", `Message ${index + 1}`, {
      id: `message-${index + 1}`,
    }),
  );

  return buildSession({
    externalSessionId,
    messages,
    status: "idle",
  });
};

const bashMessage = (id: string, command: string, meta: Partial<ToolMeta> = {}) =>
  buildMessage("tool", "Tool bash", {
    id,
    meta: {
      kind: "tool",
      partId: `${id}-part`,
      callId: `${id}-call`,
      tool: "bash",
      toolType: "bash",
      status: "completed",
      input: { command },
      ...meta,
    },
  });

describe("AgentChatThread", () => {
  test("announces a runtime message only while its session is working", async () => {
    const message = "Our systems are thinking a bit more about this request before responding.";
    const base = buildBaseModel();
    const thread = (isSessionWorking: boolean, runtimeStatusMessage: string | null) =>
      createElement(AgentChatThread, {
        model: {
          ...base,
          transcript: buildSessionTranscript(buildSession({ runtimeStatusMessage })),
          isSessionWorking,
        },
      });

    const view = render(thread(true, message));
    await act(flush);
    expect(view.getByRole("status").textContent).toContain(message);

    view.rerender(thread(false, message));
    await act(flush);
    expect(view.queryByRole("status")).toBeNull();

    view.rerender(thread(true, null));
    await act(flush);
    expect(view.queryByRole("status")).toBeNull();
  });

  test("keeps each request independent through updates, removal, and replacement instances", async () => {
    const question = buildQuestionRequest({ requestInstanceId: "question-instance" });
    const approval = buildApprovalRequest({ requestInstanceId: "approval-instance" });
    const other = buildApprovalRequest({ requestId: "permission-2", title: "Second approval" });
    const onReplyApproval = mock(async () => {});
    const onSubmitQuestionAnswers = mock(async () => {});
    const base = {
      ...buildBaseModel(),
      transcript: buildSessionTranscript(buildSession()),
      onReplyApproval,
      onSubmitQuestionAnswers,
    };
    const model = {
      ...base,
      pendingQuestionRequests: [question],
      pendingApprovalRequests: [approval, other],
    };
    const view = render(createElement(AgentChatThread, { model }));
    const approvalCard = () => {
      const card = view.container.querySelector(
        '[data-notification-attention-id="approval-instance"]',
      );
      if (!(card instanceof HTMLElement)) throw new Error("Missing approval card");
      return card;
    };
    await act(async () => {
      fireEvent.click(
        within(approvalCard()).getByRole("button", { name: "Collapse permission request" }),
      );
      fireEvent.click(view.getByRole("button", { name: "Collapse question request" }));
    });
    expect(view.getAllByRole("button", { name: "Collapse permission request" })).toHaveLength(1);
    const target = approvalCard();
    target.focus();
    expect(document.activeElement).toBe(target);
    expect(within(target).getByRole("button", { name: "Expand permission request" })).toBeTruthy();
    await act(async () => {
      view.rerender(
        createElement(AgentChatThread, {
          model: {
            ...model,
            pendingQuestionRequests: [structuredClone(question)],
            pendingApprovalRequests: [structuredClone(approval)],
          },
        }),
      );
    });
    expect(approvalCard()).toBe(target);
    expect(view.getByRole("button", { name: "Expand question request" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Expand permission request" })).toBeTruthy();

    await act(async () => {
      view.rerender(
        createElement(AgentChatThread, {
          model: {
            ...model,
            pendingQuestionRequests: [{ ...question, requestInstanceId: "replacement-question" }],
            pendingApprovalRequests: [{ ...approval, requestInstanceId: "replacement-approval" }],
          },
        }),
      );
    });
    expect(view.getByRole("button", { name: "Collapse question request" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Collapse permission request" })).toBeTruthy();
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Collapse question request" }));
      fireEvent.click(view.getByRole("button", { name: "Collapse permission request" }));
      view.rerender(createElement(AgentChatThread, { model: base }));
    });
    await act(async () => {
      view.rerender(createElement(AgentChatThread, { model }));
    });
    expect(view.getByRole("button", { name: "Collapse question request" })).toBeTruthy();
    expect(view.getAllByRole("button", { name: "Collapse permission request" })).toHaveLength(2);
    expect(onReplyApproval).not.toHaveBeenCalled();
    expect(onSubmitQuestionAnswers).not.toHaveBeenCalled();
  });

  test.each(["runtime", "directory", "workspace"] as const)(
    "isolates collapse state by %s with matching session and request IDs",
    async (scope) => {
      const session = buildSession();
      const model = {
        ...buildBaseModel(),
        transcript: buildSessionTranscript(session),
        pendingQuestionRequests: [buildQuestionRequest()],
        pendingApprovalRequests: [buildApprovalRequest()],
      };
      const nextSession = {
        ...session,
        runtimeKind: scope === "runtime" ? ("codex" as const) : session.runtimeKind,
        workingDirectory: scope === "directory" ? "/other" : session.workingDirectory,
      };
      const next = {
        ...model,
        transcript: {
          ...buildSessionTranscript(nextSession),
          workspaceId: scope === "workspace" ? "other-workspace" : model.transcript.workspaceId,
        },
      };
      const view = render(createElement(AgentChatThread, { model }));
      await act(async () => {
        fireEvent.click(view.getByRole("button", { name: "Collapse question request" }));
        fireEvent.click(view.getByRole("button", { name: "Collapse permission request" }));
      });
      await act(async () => {
        view.rerender(createElement(AgentChatThread, { model: next }));
      });
      expect(view.getByRole("button", { name: "Collapse question request" })).toBeTruthy();
      expect(view.getByRole("button", { name: "Collapse permission request" })).toBeTruthy();
      await act(async () => {
        view.rerender(createElement(AgentChatThread, { model }));
      });
      expect(view.getByRole("button", { name: "Collapse question request" })).toBeTruthy();
      expect(view.getByRole("button", { name: "Collapse permission request" })).toBeTruthy();
    },
  );

  const originalMatchMedia = globalThis.matchMedia;
  const originalResizeObserver = globalThis.ResizeObserver;
  const animationFrameDriver = createAnimationFrameTestDriver();

  beforeEach(() => {
    mockResizeObserverControllers.clear();
    globalThis.matchMedia = (query) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    });
    animationFrameDriver.installAutoFlush();
    globalThis.ResizeObserver = MockResizeObserver;
  });

  afterEach(() => {
    globalThis.matchMedia = originalMatchMedia;
    animationFrameDriver.restore();
    globalThis.ResizeObserver = originalResizeObserver;
  });

  test("shows a startup failure before a native session exists and clears it on success", () => {
    const error =
      "OpenCode could not install the OpenDucktor MCP bridge. Rename the conflicting native server, then retry.";
    const model = {
      ...buildBaseModel(),
      transcript: buildEmptyTranscript(),
      sessionAuxiliaryError: error,
    };
    const view = render(createElement(AgentChatThread, { model }));
    expect(view.getByRole("alert").textContent).toBe(error);
    view.rerender(
      createElement(AgentChatThread, {
        model: {
          ...model,
          transcript: buildSessionTranscript(buildSession()),
          sessionAuxiliaryError: null,
        },
      }),
    );
    expect(view.queryByText(error)).toBeNull();
  });

  test("renders empty state when no session is active", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildEmptyTranscript(),
          emptyState: {
            title: "Select a task to begin.",
            actionLabel: "Start Spec",
            onAction: () => {},
          },
        },
      }),
    );

    expect(html).toContain("Select a task to begin.");
    expect(html).toContain("Start Spec");
  });

  test("renders pending question and approval cards below blank transcript when filtered to zero", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildSessionTranscript(
            buildSession({
              status: "stopped",
              messages: [buildMessage("thinking", "Reasoning trace", { id: "thinking-1" })],
            }),
          ),
          pendingQuestionRequests: [buildQuestionRequest()],
          pendingApprovalRequests: [buildApprovalRequest()],
        },
      }),
    );

    expect(html).toContain("Input needed");
    expect(html).toContain("Approval required");
  });

  test("renders initializing state while autostart session is pending", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildEmptyTranscript(),
          isStarting: true,
          emptyState: {
            title: "Initializing session...",
          },
        },
      }),
    );

    expect(html).toContain("Initializing session...");
  });

  test("renders blocked warning with recheck action when studio is unavailable", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildEmptyTranscript({
            notice: {
              kind: "runtime_blocked",
              severity: "error",
              title: "Runtime unavailable",
              description: "OpenCode runtime is unavailable",
              action: {
                label: "Recheck",
                onAction: () => {},
              },
            },
          }),
          isInteractionEnabled: false,
        },
      }),
    );

    expect(html).toContain("OpenCode runtime is unavailable");
    expect(html).toContain("Recheck");
    expect(html).not.toContain("Send a message to start a new session automatically.");
  });

  test("a pending first message keeps a load failure and its Retry, and takes the place of a loader", () => {
    const onAction = mock(() => {});
    const failure: AgentChatTranscriptNotice = {
      kind: "session_failed",
      severity: "error",
      title: "Session history unavailable",
      description: "The host closed the connection.",
      action: { label: "Retry", onAction },
    };
    const thread = (notice: AgentChatTranscriptNotice) =>
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildEmptyTranscript({ notice }),
          pendingFirstMessage: { segments: [createTextSegment("Start here")], attachments: [] },
        },
      });
    const view = render(thread(failure));
    expect(view.getByText("Start here")).toBeTruthy();
    expect(view.getByText("The host closed the connection.")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    expect(onAction).toHaveBeenCalledTimes(1);

    view.rerender(thread(SESSION_LOADING_NOTICE));
    expect(view.getByText("Start here")).toBeTruthy();
    expect(view.queryByText(SESSION_LOADING_NOTICE.description)).toBeNull();
  });

  test("the first message of an open chat comes in once with the motion of a new row", () => {
    const runAnimation = HTMLElement.prototype.animate;
    let entries = 0;
    const animate = spyOn(HTMLElement.prototype, "animate").mockImplementation(function (
      this: HTMLElement,
      ...args: Parameters<HTMLElement["animate"]>
    ) {
      if (this.textContent?.includes("Start here")) entries += 1;
      return runAnimation.apply(this, args);
    });
    const pendingFirstMessage = { segments: [createTextSegment("Start here")], attachments: [] };
    const thread = (overrides: Partial<AgentChatThreadModelInput>) =>
      createElement(AgentChatThread, {
        model: { ...buildBaseModel(), transcript: buildEmptyTranscript(), ...overrides },
      });
    try {
      const view = render(thread({}));
      view.rerender(thread({ pendingFirstMessage }));
      view.rerender(thread({ pendingFirstMessage, isStarting: true }));
      expect(entries).toBe(1);
      view.unmount();

      // The draft view of a new session already showed the message.
      render(thread({ pendingFirstMessage }));
      expect(entries).toBe(1);
    } finally {
      animate.mockRestore();
    }
  });

  test("keeps renderable transcript visible when runtime readiness becomes blocked", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          isInteractionEnabled: false,
          transcript: buildSessionTranscript(
            buildSession({
              messages: [
                buildMessage("assistant", "Already loaded transcript", {
                  id: "loaded-1",
                }),
              ],
            }),
          ),
        },
      }),
    );

    expect(html).toContain("Already loaded transcript");
  });

  test("keeps the row marker and motion class without untracked vertical gap spacing", () => {
    render(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildSessionTranscript(
            buildSession({
              messages: [buildMessage("assistant", "Measured transcript row", { id: "loaded-1" })],
            }),
          ),
        },
      }),
    );

    const row = screen.getByText("Measured transcript row").closest(".agent-chat-row-motion");
    if (!row?.parentElement) {
      throw new Error("Expected transcript row wrapper");
    }

    expect(row.getAttribute("data-row-key")).toContain("loaded-1");
    expect(row.parentElement.className).not.toContain("space-y-");
  });

  test("renders failed session loading state instead of a blank transcript", () => {
    const failure = {
      code: "invalid_runtime_response",
      summary: "Codex returned invalid conversation history.",
      detail: "Codex thread/turns/list response data[0] must be an object",
      diagnosticId: "diagnostic-1",
      method: "thread/turns/list",
      pageCursor: null,
    };
    const html = renderToStaticMarkup(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildEmptyTranscript({
            notice: {
              kind: "session_failed",
              severity: "error",
              title: "Couldn't load conversation history",
              description: failure.summary,
              details: [
                { label: "Error", value: failure.detail },
                { label: "Method", value: failure.method },
                { label: "Page cursor", value: "First page" },
                { label: "Diagnostic ID", value: failure.diagnosticId },
              ],
            },
          }),
          isInteractionEnabled: false,
        },
      }),
    );

    expect(html).toContain("Couldn&#x27;t load conversation history");
    expect(html).toContain("Codex returned invalid conversation history.");
    expect(html).toContain("Show details");
    expect(html).toContain("Codex thread/turns/list response data[0] must be an object");
    expect(html).toContain("diagnostic-1");
    expect(html).not.toContain("Send a message to start a new session automatically.");
  });

  test("renders the runtime-starting overlay without unmounting transcript content", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          isInteractionEnabled: false,
          transcript: buildSessionTranscript(
            buildSession({
              messages: [
                buildMessage("assistant", "Cached transcript", {
                  id: "assistant-1",
                }),
              ],
            }),
            { notice: RUNTIME_STARTING_NOTICE },
          ),
        },
      }),
    );

    expect(html).toContain("Runtime is starting");
    expect(html).toContain("Waiting for runtime and MCP health before loading this session.");
    expect(html).toContain("Cached transcript");
  });

  test("renders transcript messages and question cards without synthetic draft rows", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildSessionTranscript(
            buildSession({
              messages: [
                buildMessage("assistant", "Done", {
                  id: "assistant-1",
                  meta: {
                    kind: "assistant",
                    agentRole: "spec",
                    profileId: "Hephaestus (Deep Agent)",
                    durationMs: 1_500,
                  },
                }),
                buildMessage("assistant", "Streaming message", {
                  id: "assistant-2",
                }),
              ],
            }),
          ),
          pendingQuestionRequests: [buildQuestionRequest()],
        },
      }),
    );

    expect(html).toContain("Worked for");
    expect(html).toContain("Streaming message");
    expect(html).toContain("Input needed");
  });

  test("renders approval cards for pending approval requests", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildSessionTranscript(buildSession()),
          pendingApprovalRequests: [
            buildApprovalRequest({
              requestId: "perm-1",
              requestType: "permission_grant",
              title: `Approve permission: ${"bash"}`,
              summary: `Approval request for ${"bash"}.`,
              affectedPaths: ["**/*.sh", "/tmp/*"],
              action: { name: "bash" },
              mutation: "read_only",
              supportedReplyOutcomes: ["approve_once", "approve_session", "reject"],
            }),
          ],
        },
      }),
    );

    expect(html).toContain("Approval required");
    expect(html).toContain("bash");
    expect(html).toContain("Affected paths:");
    expect(html).toContain("**/*.sh");
    expect(html).toContain("/tmp/*");
    expect(html).toContain("Approve once");
    expect(html).toContain("Approve for session");
    expect(html).toContain("Reject");
  });

  test("keeps pending cards and todo in a bottom stack outside the scroll region", async () => {
    const rendered = render(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildSessionTranscript(buildSession()),
          pendingQuestionRequests: [buildQuestionRequest()],
          pendingApprovalRequests: [buildApprovalRequest()],
          todos: [
            buildTodoItem({
              id: "todo-1",
              content: "Analyze current styling",
              status: "completed",
            }),
            buildTodoItem({
              id: "todo-2",
              content: "Read layout and pages",
              status: "in_progress",
            }),
          ],
        },
      }),
    );
    await act(flush);

    const scrollRegion = rendered.container.querySelector(".agent-chat-scroll-region");
    const bottomStack = rendered.container.querySelector(".agent-chat-bottom-stack");

    expect(scrollRegion?.textContent).not.toContain("Input needed");
    expect(scrollRegion?.textContent).not.toContain("Approval required");
    expect(scrollRegion?.textContent).not.toContain("Read layout and pages");
    expect(bottomStack?.textContent).toContain("Input needed");
    expect(bottomStack?.textContent).toContain("Approval required");
    expect(bottomStack?.textContent).toContain("Todo");
    expect(bottomStack?.textContent).toContain("Analyze current styling");
    expect(bottomStack?.textContent).toContain("Read layout and pages");
    if (!(bottomStack instanceof HTMLDivElement)) {
      throw new TypeError("Expected the agent chat bottom stack to be a div.");
    }
    expect(bottomStack.innerHTML.indexOf("Input needed")).toBeLessThan(
      bottomStack.innerHTML.indexOf("Approval required"),
    );
    expect(bottomStack.innerHTML.indexOf("Approval required")).toBeLessThan(
      bottomStack.innerHTML.indexOf("Todo"),
    );
  });

  test("renders the interrupted-turn resume row in the bottom stack and resumes on click", async () => {
    const onResume = mock(() => {});
    const rendered = render(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildSessionTranscript(buildSession()),
          interruptedTurnResume: {
            isPending: false,
            error: null,
            onResume,
            onCancelAutoResume: async () => {},
          },
        },
      }),
    );
    await act(flush);

    const scrollRegion = rendered.container.querySelector(".agent-chat-scroll-region");
    const bottomStack = rendered.container.querySelector(".agent-chat-bottom-stack");

    expect(scrollRegion?.textContent).not.toContain("This turn stopped before it finished.");
    expect(bottomStack?.textContent).toContain("This turn stopped before it finished.");
    expect(bottomStack?.textContent).toContain("Resume continues from where it stopped");

    fireEvent.click(screen.getByRole("button", { name: "Resume" }));

    expect(onResume).toHaveBeenCalledTimes(1);
  });

  test("disables the interrupted-turn resume row while shared interaction is disabled", async () => {
    render(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          isInteractionEnabled: false,
          transcript: buildSessionTranscript(buildSession()),
          interruptedTurnResume: {
            isPending: false,
            error: null,
            onResume: () => {},
            onCancelAutoResume: async () => {},
          },
        },
      }),
    );
    await act(flush);

    expect(screen.getByRole("button", { name: "Resume" }).hasAttribute("disabled")).toBe(true);
  });

  test("uses the Codex runtime accent for no-profile session todos", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildSessionTranscript(
            buildSession({
              runtimeKind: "codex",
              status: "idle",
            }),
          ),
          todos: [
            buildTodoItem({
              id: "todo-1",
              content: "Keep Codex todo accented",
              status: "in_progress",
            }),
          ],
          sessionAccentColor: "var(--odt-runtime-accent-codex)",
        },
      }),
    );

    expect(html).toContain("Keep Codex todo accented");
    expect(html).toContain("border-left-color:var(--odt-runtime-accent-codex)");
  });

  test("keeps explicit profile color ahead of runtime defaults for todos", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildSessionTranscript(
            buildSession({
              runtimeKind: "opencode",
              status: "idle",
            }),
          ),
          todos: [
            buildTodoItem({
              id: "todo-1",
              content: "Keep explicit todo accented",
              status: "in_progress",
            }),
          ],
          sessionAccentColor: "#123456",
        },
      }),
    );

    expect(html).toContain("Keep explicit todo accented");
    expect(html).toContain("border-left-color:#123456");
  });

  test("shows the late loader before rendering an attachment transcript after session switch", async () => {
    await withAnimationFrameTestDriver(async (animationFrameDriver) => {
      const attachmentMessages = Array.from({ length: 140 }, (_, index) =>
        buildMessage(
          "user",
          `Attachment message ${index + 1}`,
          index === 0
            ? {
                id: `attachment-message-${index + 1}`,
                meta: {
                  kind: "user",
                  state: "read",
                  parts: [
                    {
                      kind: "attachment",
                      attachment: {
                        id: "attachment-1",
                        name: "spec.md",
                        kind: "pdf",
                        path: "/tmp/spec.md",
                      },
                    },
                  ],
                },
              }
            : {
                id: `attachment-message-${index + 1}`,
              },
        ),
      );

      const rendered = render(
        createElement(AgentChatThread, {
          model: {
            ...buildBaseModel(),
            transcript: buildSessionTranscript(
              buildSession({
                externalSessionId: "session-normal",
                messages: [
                  buildMessage("assistant", "Baseline transcript", {
                    id: "assistant-1",
                  }),
                ],
              }),
            ),
          },
        }),
      );

      rendered.rerender(
        createElement(AgentChatThread, {
          model: {
            ...buildBaseModel(),
            transcript: buildSessionTranscript(
              buildSession({
                externalSessionId: "session-attachments",
                messages: attachmentMessages,
              }),
            ),
          },
        }),
      );

      expect(rendered.queryByRole("status", { name: "Loading session" })).not.toBeNull();
      expect(rendered.queryByText("Attachment message 140")).toBeNull();

      await animationFrameDriver.flushFrames();
      await animationFrameDriver.flushTimers();
      await rendered.findByText("Attachment message 140");
      expect(
        rendered.queryByText(`Attachment message ${140 - AGENT_CHAT_ROW_WINDOW_SIZE + 1}`),
      ).not.toBeNull();
      expect(rendered.queryByText("Attachment message 1")).toBeNull();
      expect(rendered.container.querySelector('[style*="content-visibility"]')).toBeNull();

      rendered.unmount();
    });
  });

  // Renders and switches a large cached transcript, which can exceed 1000 ms on a loaded CI runner.
  test("renders cached large transcripts immediately after switching back", async () => {
    await withAnimationFrameTestDriver(async (animationFrameDriver) => {
      const largeMessages = Array.from({ length: 18 }, (_, turnIndex) => [
        buildMessage("user", `Turn ${turnIndex + 1} request`, {
          id: `turn-${turnIndex + 1}-user`,
        }),
        ...Array.from({ length: 18 }, (_, replyIndex) =>
          buildMessage("assistant", `Turn ${turnIndex + 1} reply ${replyIndex + 1}`, {
            id: `turn-${turnIndex + 1}-assistant-${replyIndex + 1}`,
          }),
        ),
      ]).flat();
      const largeSession = buildSession({
        externalSessionId: "session-cached-large",
        status: "idle",
        messages: createSessionMessagesState("session-cached-large", largeMessages, 1),
      });
      const smallSession = buildSession({
        externalSessionId: "session-small",
        messages: [
          buildMessage("assistant", "Small transcript", {
            id: "small-assistant-1",
          }),
        ],
      });
      const rendered = render(
        createElement(AgentChatThread, {
          model: {
            ...buildBaseModel(),
            transcript: buildSessionTranscript(largeSession),
          },
        }),
      );

      await animationFrameDriver.flushFrames();
      await animationFrameDriver.flushTimers();
      await rendered.findByText("Turn 18 reply 18");

      rendered.rerender(
        createElement(AgentChatThread, {
          model: {
            ...buildBaseModel(),
            transcript: buildSessionTranscript(smallSession),
          },
        }),
      );
      await animationFrameDriver.flushFrames();
      await animationFrameDriver.flushTimers();
      await rendered.findByText("Small transcript");

      const animate = spyOn(HTMLElement.prototype, "animate");
      rendered.rerender(
        createElement(AgentChatThread, {
          model: {
            ...buildBaseModel(),
            transcript: buildSessionTranscript(
              buildSession({
                ...largeSession,
                messages: createSessionMessagesState("session-cached-large", largeMessages, 1),
              }),
            ),
          },
        }),
      );

      expect(rendered.queryByRole("status", { name: "Loading session" })).toBeNull();
      expect(rendered.queryByText("Turn 18 reply 18")).not.toBeNull();
      // Rows that the transcript has at once show without motion.
      expect(animate).not.toHaveBeenCalled();
      animate.mockRestore();
      const immediateRowCount = rendered.container.querySelectorAll("[data-row-key]").length;
      expect(immediateRowCount).toBeGreaterThan(0);
      // Keep the session switch within the budget of 60 mounted rows.
      expect(immediateRowCount).toBeLessThanOrEqual(60);
      expect(rendered.queryByText("Turn 1 request")).toBeNull();

      rendered.unmount();
    });
  }, 5_000);

  test("keeps stale same-session rows visible without a loading overlay", async () => {
    await withAnimationFrameTestDriver(async () => {
      const initialMessages = [
        buildMessage("assistant", "Baseline transcript", { id: "assistant-1" }),
      ];
      const session = buildSession({
        externalSessionId: "session-streaming",
        messages: initialMessages,
      });
      const rendered = render(
        createElement(AgentChatThread, {
          model: {
            ...buildBaseModel(),
            transcript: buildSessionTranscript(session),
          },
        }),
      );

      rendered.rerender(
        createElement(AgentChatThread, {
          model: {
            ...buildBaseModel(),
            transcript: buildSessionTranscript({
              ...session,
              activityState: "running",
              messages: createSessionMessagesState("session-streaming", [
                ...initialMessages,
                buildMessage("assistant", "Streaming update", {
                  id: "assistant-2",
                }),
              ]),
            }),
          },
        }),
      );

      expect(rendered.queryByText("Loading session")).toBeNull();
      expect(rendered.queryByText("Baseline transcript")).not.toBeNull();
      expect(rendered.queryByText("Streaming update")).not.toBeNull();

      rendered.unmount();
    });
  });

  test("adds bottom spacing before the composer when the last bottom-stack item is a question", async () => {
    const rendered = render(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildSessionTranscript(buildSession()),
          pendingQuestionRequests: [buildQuestionRequest()],
        },
      }),
    );
    await act(flush);

    const bottomStack = rendered.container.querySelector(".agent-chat-bottom-stack");
    expect(bottomStack?.className).toContain("pb-3");
    expect(bottomStack?.parentElement?.className).toContain("min-h-0");
    expect(bottomStack?.parentElement?.className).toContain("overflow-y-auto");
  });

  test("keeps the todo panel flush with the composer when todo is the last bottom-stack item", async () => {
    const rendered = render(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildSessionTranscript(buildSession()),
          pendingQuestionRequests: [buildQuestionRequest()],
          todos: [
            buildTodoItem({
              id: "todo-1",
              content: "Read layout and pages",
              status: "in_progress",
            }),
          ],
        },
      }),
    );
    await act(flush);

    const bottomStack = rendered.container.querySelector(".agent-chat-bottom-stack");
    expect(bottomStack?.className).toContain("pb-0");
  });

  test("refreshes rendered rows when the session gains new visible rows", async () => {
    const session = buildLongSession("session-grow", 80);
    const model = {
      ...buildBaseModel(),
      transcript: buildSessionTranscript(session),
    };

    const rendered = render(
      createElement(AgentChatThread, {
        model,
      }),
    );
    await act(flush);

    expect(rendered.container.textContent).toContain("Message 80");

    const nextSession = buildLongSession("session-grow", 81);

    rendered.rerender(
      createElement(AgentChatThread, {
        model: {
          ...model,
          transcript: buildSessionTranscript(nextSession),
        },
      }),
    );
    await waitFor(() => {
      expect(rendered.container.textContent).toContain("Message 81");
    });
  });

  test("shows the skeleton of a pending transcript late, so a fast load shows none", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildEmptyTranscript({
            shouldResetWindow: true,
            notice: SESSION_LOADING_NOTICE,
          }),
        },
      }),
    );

    // The skeleton renders at once, and its style keeps it hidden for its delay.
    expect(html).toMatch(
      /role="status"[^>]*aria-label="Loading session"[^>]*class="[^"]*\bfade-in-late\b/,
    );
  });

  test("shows the load notice of a session without messages instead of a skeleton", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildSessionTranscript(
            buildSession({ externalSessionId: "session-without-messages", messages: [] }),
            {
              notice: RUNTIME_STARTING_NOTICE,
            },
          ),
        },
      }),
    );

    // The session has its rows: none. So its notice shows, and no skeleton waits for rows.
    expect(html).toContain("Waiting for runtime and MCP health before loading this session.");
    expect(html).not.toContain('role="status"');
  });

  test("shows the notice of a load that fails at once, without the skeleton", async () => {
    const loadingModel = (notice: AgentChatTranscriptNotice) =>
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildEmptyTranscript({
            displayedSessionKey: "session-failed-load",
            shouldResetWindow: true,
            notice,
          }),
        },
      });
    const rendered = render(loadingModel(SESSION_LOADING_NOTICE));
    expect(await rendered.findByRole("status", { name: "Loading session" })).toBeTruthy();

    rendered.rerender(
      loadingModel({
        kind: "session_failed",
        severity: "error",
        title: "Failed to load session",
        description: "History unavailable",
      }),
    );

    expect(rendered.queryByRole("status", { name: "Loading session" })).toBeNull();
    expect(rendered.getByText("Failed to load session")).toBeTruthy();
  });

  test("shows the skeleton of a load, reveals the rows once, and shows them at once on return", async () => {
    const session = buildSession({
      externalSessionId: "session-slow-load",
      messages: [
        buildMessage("user", "Hello", { id: "user-hello" }),
        buildMessage("assistant", "Hi", { id: "assistant-hi" }),
      ],
    });
    const displayedSessionKey = agentSessionIdentityKey(session);
    const animated: { row: string | null; keyframes: Parameters<HTMLElement["animate"]>[0] }[] = [];
    const runAnimation = HTMLElement.prototype.animate;
    const animate = spyOn(HTMLElement.prototype, "animate").mockImplementation(function (
      this: HTMLElement,
      ...args: Parameters<HTMLElement["animate"]>
    ) {
      animated.push({ row: this.getAttribute("data-row-key"), keyframes: args[0] });
      return runAnimation.apply(this, args);
    });
    // Happy DOM has no layout. The view is 400 px tall, and each row is 50 px tall in it, so no
    // row splits.
    const bounds = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const height = this.hasAttribute("data-row-key") ? 50 : 400;
        return DOMRect.fromRect({ x: 0, y: 0, width: 400, height });
      },
    );
    // A kept session sits in a hidden `<Activity>`, as in the thread panes and session views.
    const thread = (
      transcript: AgentChatThreadModelInput["transcript"],
      mode: "visible" | "hidden",
    ) =>
      createElement(Activity, {
        mode,
        children: createElement(AgentChatThread, { model: { ...buildBaseModel(), transcript } }),
      });
    const loaded = buildSessionTranscript(session, { displayedSessionKey });
    try {
      const rendered = render(
        thread(
          buildEmptyTranscript({
            displayedSessionKey,
            shouldResetWindow: true,
            notice: SESSION_LOADING_NOTICE,
          }),
          "visible",
        ),
      );
      expect(rendered.getByRole("status", { name: "Loading session" })).toBeTruthy();
      // Only assistive technology reads the label.
      expect(rendered.queryByText("Loading session")).toBeNull();

      rendered.rerender(thread(loaded, "visible"));
      expect(await rendered.findByText("Hello")).toBeTruthy();
      expect(rendered.queryByRole("status", { name: "Loading session" })).toBeNull();
      // The latest row comes first, and the motion moves only opacity and transform.
      expect(animated.map((entry) => entry.row)).toEqual([
        expect.stringMatching(/assistant-hi:0$/),
        expect.stringMatching(/assistant-hi:0:duration$/),
        expect.stringMatching(/user-hello:0$/),
      ]);
      for (const { keyframes } of animated) {
        expect(Array.isArray(keyframes)).toBe(true);
        for (const frame of Array.isArray(keyframes) ? keyframes : []) {
          expect(Object.keys(frame).sort()).toEqual(["opacity", "transform"]);
        }
      }

      // A return to the kept session shows its rows at once, without the reveal again.
      const revealCount = animated.length;
      rendered.rerender(thread(loaded, "hidden"));
      rendered.rerender(thread(loaded, "visible"));
      await act(async () => {});
      expect(rendered.getByText("Hello")).toBeTruthy();
      expect(animated).toHaveLength(revealCount);

      // A load that ends while the session is hidden shows its rows at once when it shows.
      const later = buildSession({
        externalSessionId: "session-hidden-load",
        messages: [buildMessage("assistant", "Done while hidden", { id: "assistant-hidden" })],
      });
      const laterKey = agentSessionIdentityKey(later);
      rendered.rerender(
        thread(
          buildEmptyTranscript({
            displayedSessionKey: laterKey,
            shouldResetWindow: true,
            notice: SESSION_LOADING_NOTICE,
          }),
          "hidden",
        ),
      );
      rendered.rerender(
        thread(buildSessionTranscript(later, { displayedSessionKey: laterKey }), "hidden"),
      );
      await act(async () => {});
      rendered.rerender(
        thread(buildSessionTranscript(later, { displayedSessionKey: laterKey }), "visible"),
      );
      expect(await rendered.findByText("Done while hidden")).toBeTruthy();
      expect(animated).toHaveLength(revealCount);
      rendered.unmount();
    } finally {
      animate.mockRestore();
      bounds.mockRestore();
    }
  });

  test("reveals a tall message by its blocks, from the bottom up", async () => {
    const session = buildSession({
      externalSessionId: "session-tall-answer",
      messages: [
        buildMessage("assistant", "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.", {
          id: "assistant-tall",
          meta: { kind: "assistant", isFinal: true },
        }),
      ],
    });
    const displayedSessionKey = agentSessionIdentityKey(session);
    const animated: HTMLElement[] = [];
    const runAnimation = HTMLElement.prototype.animate;
    const animate = spyOn(HTMLElement.prototype, "animate").mockImplementation(function (
      this: HTMLElement,
      ...args: Parameters<HTMLElement["animate"]>
    ) {
      animated.push(this);
      return runAnimation.apply(this, args);
    });
    // Happy DOM has no layout: each element takes the whole 400 px view, so the message splits.
    const bounds = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 400 }),
    );
    try {
      const rendered = render(
        createElement(AgentChatThread, {
          model: {
            ...buildBaseModel(),
            transcript: buildEmptyTranscript({
              displayedSessionKey,
              shouldResetWindow: true,
              notice: SESSION_LOADING_NOTICE,
            }),
          },
        }),
      );
      rendered.rerender(
        createElement(AgentChatThread, {
          model: {
            ...buildBaseModel(),
            transcript: buildSessionTranscript(session, { displayedSessionKey }),
          },
        }),
      );
      await rendered.findByText("Third paragraph.");

      const paragraphs = animated.filter((element) => element.tagName === "P");
      expect(paragraphs.map((element) => element.textContent)).toEqual([
        "Third paragraph.",
        "Second paragraph.",
        "First paragraph.",
      ]);
      // No part moves inside another part that moves.
      for (const element of animated) {
        expect(animated.some((other) => other !== element && other.contains(element))).toBe(false);
      }
      rendered.unmount();
    } finally {
      animate.mockRestore();
      bounds.mockRestore();
    }
  });

  test("keeps the tool details open while same-session history load appends messages", async () => {
    const messages = [
      buildMessage("tool", "Tool read_task completed", {
        id: "tool-1",
        meta: {
          kind: "tool",
          partId: "part-1",
          callId: "call-1",
          tool: "read_task",
          toolType: "generic",
          status: "completed",
          input: { taskId: "openducktor-d4li" },
          output: '{"task":{"id":"openducktor-d4li","title":"Fix chat flicker"}}',
        },
      }),
    ];
    const session = buildSession({
      externalSessionId: "session-tool-history-loading",
      messages,
    });
    const model = {
      ...buildBaseModel(),
      transcript: buildSessionTranscript(session),
    };

    const rendered = render(createElement(AgentChatThread, { model }));
    await act(flush);

    const toolRow = rendered.container.querySelector<HTMLButtonElement>("button[aria-pressed]");
    if (!toolRow) {
      throw new Error("Expected a tool row that opens its details");
    }
    await act(async () => toolRow.click());
    expect(screen.getByRole("complementary").textContent).toContain("Fix chat flicker");

    rendered.rerender(
      createElement(AgentChatThread, {
        model: {
          ...model,
          transcript: buildSessionTranscript(
            buildSession({
              ...session,
              messages: [
                ...messages,
                buildMessage("assistant", "Next streamed response", {
                  id: "assistant-2",
                }),
              ],
            }),
          ),
        },
      }),
    );
    await act(flush);

    expect(toolRow.isConnected).toBe(true);
    expect(toolRow.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("complementary").textContent).toContain("Fix chat flicker");
  });

  test("counts every command of a tool run that the row window cuts", async () => {
    const commands = Array.from({ length: 30 }, (_, index) =>
      bashMessage(`bash-${index}`, `echo ${index}`),
    );
    commands[3] = bashMessage("bash-3", "echo 3", {
      status: "error",
      error: "Shell command exited with code 1.",
    });
    const rendered = render(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildSessionTranscript(
            buildSession({ externalSessionId: "session-long-shell-run", messages: commands }),
          ),
        },
      }),
    );
    await act(flush);

    expect(rendered.container.querySelectorAll("[data-row-key]").length).toBeLessThan(30);
    expect(rendered.getByRole("region", { name: "30 commands" }).textContent).toContain("1 failed");
  });

  const longRunModel = (commandCount: number, { withAnswer = true } = {}) => {
    const commands = Array.from({ length: commandCount }, (_, index) =>
      bashMessage(`check-${index}`, `echo check ${index}`),
    );
    return {
      ...buildBaseModel(),
      transcript: buildSessionTranscript(
        buildSession({
          externalSessionId: "session-folded-run",
          messages: [
            buildMessage("user", "Run every check", { id: "user-checks" }),
            ...commands,
            ...(withAnswer
              ? [buildMessage("assistant", "All checks ran.", { id: "assistant-checks" })]
              : []),
          ],
        }),
      ),
    };
  };

  const renderLongRun = (commandCount: number) => {
    return render(
      createElement(AgentChatThread, {
        model: { ...longRunModel(commandCount), messagesContainerRef: createRef<HTMLDivElement>() },
      }),
    );
  };

  test("a long tool run at the end of the transcript shows each new call at once", async () => {
    const messagesContainerRef = createRef<HTMLDivElement>();
    // The agent still runs commands, so the run ends the transcript.
    const runOf = (commandCount: number) =>
      createElement(AgentChatThread, {
        model: { ...longRunModel(commandCount, { withAnswer: false }), messagesContainerRef },
      });
    const rendered = render(runOf(7));
    await act(flush);
    expect(screen.getByText("echo check 6")).toBeTruthy();

    // Each new call takes the place of the oldest shown call, so the row count stays the same.
    for (const commandCount of [8, 9]) {
      rendered.rerender(runOf(commandCount));
      expect(screen.getByText(`echo check ${commandCount - 1}`)).toBeTruthy();
      expect(screen.getByText(`echo check ${commandCount - 2}`)).toBeTruthy();
    }
  });

  test("the message after a long tool run keeps the shown calls of the run mounted", async () => {
    const messagesContainerRef = createRef<HTMLDivElement>();
    const runOf = (commandCount: number, withAnswer: boolean) =>
      createElement(AgentChatThread, {
        model: { ...longRunModel(commandCount, { withAnswer }), messagesContainerRef },
      });
    const rendered = render(runOf(7, false));
    await act(flush);
    // The new calls take the place of the oldest shown calls, so the last row of the window
    // changes while the row count stays the same.
    rendered.rerender(runOf(9, false));
    await act(flush);
    const latestCall = screen.getByText("echo check 8").closest("li");

    rendered.rerender(runOf(9, true));
    await act(flush);

    expect(screen.getByText("All checks ran.")).toBeTruthy();
    expect(screen.getByText("echo check 8").closest("li")).toBe(latestCall);
  });

  test("a tool run of one call has its header, and a running call shows bars for its icon", async () => {
    render(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          transcript: buildSessionTranscript(
            buildSession({
              externalSessionId: "session-running-call",
              messages: [
                buildMessage("user", "Run the tests", { id: "user-tests" }),
                bashMessage("tests", "bun test", { status: "running" }),
              ],
            }),
          ),
        },
      }),
    );
    await act(flush);

    expect(screen.getByRole("button", { name: /1 command/ })).toBeTruthy();
    expect(
      screen.getByRole("img", { name: "Running" }).querySelector(".agent-tool-running"),
    ).toBeTruthy();
  });

  test("a row that a live session adds comes in with a short motion, unlike loaded rows", async () => {
    const animated: Element[] = [];
    // The rows are HTML elements. Other tests spy on the same prototype, so this one does too.
    const runAnimation = HTMLElement.prototype.animate;
    const animate = spyOn(HTMLElement.prototype, "animate").mockImplementation(function (
      this: HTMLElement,
      ...args: Parameters<HTMLElement["animate"]>
    ) {
      animated.push(this);
      return runAnimation.apply(this, args);
    });
    const messagesContainerRef = createRef<HTMLDivElement>();
    const sessionOf = (messages: ReturnType<typeof buildMessage>[]) =>
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          messagesContainerRef,
          transcript: buildSessionTranscript(
            buildSession({ externalSessionId: "session-live-rows", messages }),
          ),
        },
      });
    const loaded = [
      buildMessage("user", "Hello", { id: "user-hello" }),
      buildMessage("assistant", "Hi", { id: "assistant-hi" }),
    ];
    const rendered = render(sessionOf(loaded));
    await act(flush);
    expect(animated).toEqual([]);

    rendered.rerender(sessionOf([...loaded, buildMessage("user", "Again", { id: "user-again" })]));
    await act(flush);

    expect(animated.map((element) => element.getAttribute("data-row-key"))).toEqual([
      expect.stringContaining("user-again"),
    ]);
    animate.mockRestore();
  });

  test("appending live messages in grouped mode commits once per update and slides open tool runs", async () => {
    const animatedKeyframes: Array<{
      isRow: boolean;
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
    }> = [];
    const runAnimation = HTMLElement.prototype.animate;
    const animate = spyOn(HTMLElement.prototype, "animate").mockImplementation(function (
      this: HTMLElement,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions,
    ) {
      animatedKeyframes.push({ isRow: this.hasAttribute("data-row-key"), keyframes });
      return runAnimation.call(this, keyframes, options);
    });
    const rectSpy = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.tagName === "LI") return new DOMRect(0, 0, 600, 26);
        if (this.hasAttribute("data-row-key")) return new DOMRect(0, 0, 600, 56);
        return new DOMRect(0, 0, 600, 180);
      },
    );
    const messagesContainerRef = createRef<HTMLDivElement>();
    const groupedSettings = createChatSettingsFixture({
      groupToolCalls: true,
      collapseFinishedToolCalls: true,
      showThinkingMessages: false,
    });
    const baseModel = buildBaseModel();
    let commits = 0;
    let nestedCommits = 0;
    let version = 1;
    const renderTree = (
      messages: ReturnType<typeof buildMessage>[],
      settings = groupedSettings,
    ) => {
      version += 1;
      const session = {
        // Keep message object references intact across updates; buildSession clones messages.
        ...buildSession({
          externalSessionId: "session-grouped-commits",
          status: "running",
        }),
        messages: createSessionMessagesState("session-grouped-commits", messages, version),
      };
      return createElement(
        Profiler,
        {
          id: "grouped-transcript",
          onRender: (_id: string, phase: "mount" | "update" | "nested-update") => {
            commits += 1;
            if (phase === "nested-update") nestedCommits += 1;
          },
        },
        createElement(
          AgentChatSettingsProvider,
          { value: settings },
          createElement(AgentChatThreads, {
            model: completeThreadModel({
              ...baseModel,
              messagesContainerRef,
              transcript: buildSessionTranscript(session),
            }),
          }),
        ),
      );
    };

    const messages = [
      buildMessage("user", "Q1", { id: "u1" }),
      buildMessage("assistant", "A1", { id: "a1", meta: { kind: "assistant", isFinal: true } }),
      buildMessage("user", "Q2", { id: "u2" }),
      buildMessage("assistant", "A2", { id: "a2", meta: { kind: "assistant", isFinal: true } }),
      buildMessage("user", "Q3", { id: "u3" }),
      buildMessage("assistant", "Working", {
        id: "a3",
        meta: { kind: "assistant", isFinal: false },
      }),
    ];
    const rendered = render(renderTree(messages));
    const dispose = restoreAfterTestBody(() => {
      rectSpy.mockRestore();
      animate.mockRestore();
      rendered.unmount();
    });

    try {
      await act(flush);

      const container = messagesContainerRef.current;
      if (!container) throw new Error("Expected messages container");
      let scrollTopValue = 156;
      Object.defineProperty(container, "clientHeight", { configurable: true, value: 180 });
      Object.defineProperty(container, "scrollHeight", {
        configurable: true,
        get: () =>
          container.querySelectorAll("[data-row-key]").length * 56 +
          container.querySelectorAll("li").length * 26,
      });
      Object.defineProperty(container, "scrollTop", {
        configurable: true,
        get: () => scrollTopValue,
        set: (value: number) => {
          const max = Math.max(0, container.scrollHeight - container.clientHeight);
          scrollTopValue = Math.max(0, Math.min(value, max));
        },
      });
      // Sync initial overflow edges (nearTop=false) before profiling live updates.
      await act(async () => {
        container.dispatchEvent(new Event("scroll"));
        await flush();
      });

      // Mounting a brand-new ToolRunGroup (with CssPresenceReveal) commits once with zero nested renders.
      commits = 0;
      nestedCommits = 0;
      messages.push(bashMessage("t1", "echo t1", { status: "running" }));
      rendered.rerender(renderTree([...messages]));
      await act(flush);
      expect(commits).toBe(1);
      expect(nestedCommits).toBe(0);

      // Adding call 2 to the open tail run commits once and slides the transcript by the new line height.
      commits = 0;
      nestedCommits = 0;
      animatedKeyframes.length = 0;
      messages.push(bashMessage("t2", "echo t2", { status: "running" }));
      rendered.rerender(renderTree([...messages]));
      await act(flush);
      expect(commits).toBe(1);
      expect(nestedCommits).toBe(0);
      expect(container.scrollTop).toBe(container.scrollHeight - container.clientHeight);
      expect(animatedKeyframes).toContainEqual({
        isRow: false,
        keyframes: [{ transform: "translateY(26px)" }, { transform: "none" }],
      });

      // Toggling groupToolCalls off expands the run into individual rows without animating history.
      animatedKeyframes.length = 0;
      const ungroupedSettings = createChatSettingsFixture({
        groupToolCalls: false,
        collapseFinishedToolCalls: true,
        showThinkingMessages: false,
      });
      rendered.rerender(renderTree([...messages], ungroupedSettings));
      await act(flush);
      expect(animatedKeyframes).toEqual([]);
    } finally {
      dispose();
    }
  });

  test("skips transcript slide and row entry motion when reduced motion is preferred", async () => {
    const animate = spyOn(HTMLElement.prototype, "animate");
    const originalMatchMedia = window.matchMedia.bind(window);
    const matchMedia = spyOn(window, "matchMedia").mockImplementation((query: string) => {
      const list = originalMatchMedia(query);
      Object.defineProperty(list, "matches", {
        configurable: true,
        value: query === "(prefers-reduced-motion: reduce)",
      });
      return list;
    });
    const messagesContainerRef = createRef<HTMLDivElement>();
    const sessionOf = (messages: ReturnType<typeof buildMessage>[]) =>
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          messagesContainerRef,
          transcript: buildSessionTranscript(
            buildSession({ externalSessionId: "session-reduced-motion", messages }),
          ),
        },
      });
    const loaded = [
      buildMessage("user", "Hello", { id: "user-hello" }),
      buildMessage("assistant", "Hi", { id: "assistant-hi" }),
    ];
    const rendered = render(sessionOf(loaded));
    const dispose = restoreAfterTestBody(() => {
      matchMedia.mockRestore();
      animate.mockRestore();
      rendered.unmount();
    });

    try {
      await act(flush);
      animate.mockClear();

      rendered.rerender(
        sessionOf([...loaded, buildMessage("assistant", "Next", { id: "assistant-next" })]),
      );
      await act(flush);

      expect(animate).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  test("a finished tool run folds once a message follows it, and stays open once opened", async () => {
    const command = (status: "running" | "completed") =>
      bashMessage("tests", "bun test", { status });
    const sessionOf = (messages: ReturnType<typeof buildMessage>[]) =>
      createElement(
        AgentChatSettingsProvider,
        { value: createChatSettingsFixture({ collapseFinishedToolCalls: true }) },
        createElement(AgentChatThreadComponent, {
          model: completeThreadModel({
            ...buildBaseModel(),
            transcript: buildSessionTranscript(
              buildSession({ externalSessionId: "session-collapse", messages }),
            ),
          }),
        }),
      );
    const ask = buildMessage("user", "Run the tests", { id: "user-tests" });
    const answer = buildMessage("assistant", "The tests pass.", { id: "answer" });
    const rendered = render(sessionOf([ask, command("running")]));
    await act(flush);
    const header = screen.getByRole("button", { name: /1 command/ });
    expect(header.getAttribute("aria-expanded")).toBe("true");

    // The run finished, but nothing follows it yet.
    rendered.rerender(sessionOf([ask, command("completed")]));
    await act(flush);
    expect(header.getAttribute("aria-expanded")).toBe("true");

    rendered.rerender(sessionOf([ask, command("completed"), answer]));
    await act(flush);
    expect(header.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(header);
    await act(flush);
    rendered.rerender(
      sessionOf([ask, command("completed"), answer, buildMessage("user", "Thanks", { id: "u2" })]),
    );
    await act(flush);
    expect(header.getAttribute("aria-expanded")).toBe("true");
  });

  test("a long tool run shows its latest calls, and a page of earlier calls on request", async () => {
    const rendered = renderLongRun(40);
    await act(flush);

    // The run shows its latest calls under a control, so the answer after it stays in reach.
    expect(screen.getByText("All checks ran.")).toBeTruthy();
    expect(screen.getByText("echo check 39")).toBeTruthy();
    expect(screen.queryByText("echo check 35")).toBeNull();
    // The call before the latest calls waits hidden above them, to go out when a call comes.
    expect(screen.getByText("echo check 36").closest("[aria-hidden='true']")).toBeTruthy();
    const header = screen.getByRole("button", { name: /40 commands/ });

    // The earlier calls show a page at a time, and hide again.
    fireEvent.click(screen.getByRole("button", { name: "Show 25 of 37 earlier calls" }));
    await act(flush);
    expect(screen.getByText("echo check 12")).toBeTruthy();
    expect(screen.queryByText("echo check 11")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hide 25 earlier calls" }));
    await act(flush);
    expect(screen.queryByText("echo check 12")).toBeNull();

    fireEvent.click(header);
    await act(flush);

    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByText("All checks ran.")).toBeTruthy();
    // The calls close like an accordion, and leave once their transition ends.
    await waitFor(() => expect(screen.queryByText("echo check 39")).toBeNull());
    // The user message, the run, and the final answer with its turn duration row.
    expect(rendered.container.querySelectorAll("[data-row-key]")).toHaveLength(4);

    fireEvent.click(header);
    await act(flush);

    // The run opens again with its latest calls.
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "Show 25 of 37 earlier calls" })).toBeTruthy();
    expect(screen.getByText("echo check 39")).toBeTruthy();
  });

  test("a long tool run shows as many latest calls as the chat setting gives", async () => {
    const model = completeThreadModel({
      ...longRunModel(8),
      messagesContainerRef: createRef<HTMLDivElement>(),
    });
    const threadOf = (toolGroupVisibleCalls: number) =>
      createElement(
        AgentChatSettingsProvider,
        {
          value: createChatSettingsFixture({
            collapseFinishedToolCalls: false,
            toolGroupVisibleCalls,
          }),
        },
        createElement(AgentChatThreadComponent, { model }),
      );
    const rendered = render(threadOf(5));
    await act(flush);
    expect(screen.getByRole("button", { name: "Show 3 earlier calls" })).toBeTruthy();

    rendered.rerender(threadOf(1));
    await act(flush);
    expect(screen.getByRole("button", { name: "Show 7 earlier calls" })).toBeTruthy();
    expect(screen.getByText("echo check 7")).toBeTruthy();
    expect(screen.queryByText("echo check 5")).toBeNull();
  });

  test("showing every earlier call of a run longer than the row window keeps the rows above it", async () => {
    const rendered = renderLongRun(80);
    await act(flush);
    const earlierCallControls = (label: string) =>
      within(screen.getByText(label).closest("button")!.parentElement!);

    for (const name of [
      "Show 25 of 77 earlier calls",
      "Show 25 of 52 earlier calls",
      "Show 27 earlier calls",
    ]) {
      fireEvent.click(earlierCallControls(name).getByRole("button", { name }));
      await act(flush);
    }

    // The window keeps the rows above the run, so nothing above the header moves, and mounts the
    // first calls under it, up to the most rows that it mounts.
    const controls = earlierCallControls("Hide 77 earlier calls");
    expect(controls.queryByRole("button", { name: /Show .* earlier calls/ })).toBeNull();
    expect(controls.getByRole("button", { name: "Hide 77 earlier calls" })).toBeTruthy();
    expect(screen.getByText("echo check 0")).toBeTruthy();
    expect(screen.getByText("Run every check")).toBeTruthy();
    expect(rendered.container.querySelectorAll("[data-row-key]").length).toBeLessThanOrEqual(60);
  });

  test("shows each call as its own tool row when tool call groups are off", async () => {
    const commands = ["bun run lint", "bun run test"].map((command, index) =>
      bashMessage(`ungrouped-${index}`, command),
    );
    const rendered = render(
      createElement(
        AgentChatSettingsProvider,
        { value: createChatSettingsFixture({ groupToolCalls: false }) },
        createElement(AgentChatThreadComponent, {
          model: completeThreadModel({
            ...buildBaseModel(),
            transcript: buildSessionTranscript(
              buildSession({
                messages: [buildMessage("user", "Check it", { id: "user-check" }), ...commands],
              }),
            ),
          }),
        }),
      ),
    );
    await act(flush);

    expect(screen.queryByRole("button", { name: /2 commands/ })).toBeNull();
    expect(rendered.container.querySelectorAll('[data-slot="tool-name"]')).toHaveLength(2);
  });

  test("renders native scroll controls for top and bottom navigation", async () => {
    const rendered = render(
      createElement(AgentChatThread, {
        model: {
          ...buildBaseModel(),
          messagesContainerRef: createRef<HTMLDivElement>(),
          transcript: buildSessionTranscript(buildLongSession("session-scroll", 80)),
        },
      }),
    );
    await act(flush);

    const containerNode = rendered.container.querySelector(".hide-scrollbar");
    if (!containerNode) {
      throw new Error("Expected messages container node");
    }
    Object.defineProperty(containerNode, "clientHeight", {
      configurable: true,
      value: 320,
    });
    Object.defineProperty(containerNode, "scrollHeight", {
      configurable: true,
      value: 2000,
    });
    Object.defineProperty(containerNode, "scrollTop", {
      configurable: true,
      writable: true,
      value: 1680,
    });

    const scrollToTopButton = screen.getByRole("button", {
      name: "Scroll to top",
    });
    const scrollToBottomButton = screen.getByRole("button", {
      name: "Scroll to bottom",
    });

    fireEvent.click(scrollToTopButton);
    await act(flush);

    expect(containerNode.scrollTop).toBe(0);

    fireEvent.click(scrollToBottomButton);
    await act(flush);

    expect(containerNode.scrollTop).toBe(2_000);
  });
  describe("conversation minimap", () => {
    const renderWithMinimapFrame = (
      messages: ReturnType<typeof buildMessage>[],
      options: { frameWidth?: number; showConversationMinimap?: boolean; inDialog?: boolean } = {},
    ) => {
      // happy-dom has no layout, so every element reports the size of a desktop transcript.
      const rectSpy = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
        () => new DOMRect(0, 0, options.frameWidth ?? 800, 600),
      );
      const thread = createElement(AgentChatThreadComponent, {
        model: completeThreadModel({
          ...buildBaseModel(),
          transcript: buildSessionTranscript(buildSession({ messages })),
        }),
      });
      const view = render(
        createElement(
          AgentChatSettingsProvider,
          {
            value: createChatSettingsFixture({
              showConversationMinimap: options.showConversationMinimap ?? true,
            }),
          },
          options.inDialog
            ? createElement(
                Dialog,
                { open: true },
                createElement(
                  DialogContent,
                  null,
                  createElement(DialogTitle, null, "Subagent transcript"),
                  thread,
                ),
              )
            : thread,
        ),
      );
      return {
        view,
        // A dialog renders in a portal outside the render container.
        scrollRegion: document.querySelector<HTMLElement>(".agent-chat-scroll-region"),
        cleanup: () => {
          view.unmount();
          rectSpy.mockRestore();
        },
      };
    };

    const twoUserMessages = () => [
      buildMessage("user", "First question", { id: "user-1" }),
      buildMessage("assistant", "First answer", { id: "assistant-1" }),
      buildMessage("user", "Second question", { id: "user-2" }),
    ];

    test("shows one option per user message and moves the transcript beside the rail", () => {
      const { view, scrollRegion, cleanup } = renderWithMinimapFrame(twoUserMessages());
      try {
        const rail = view.getByRole("listbox", { name: "User messages" });
        expect(
          within(rail)
            .getAllByRole("option", { hidden: true })
            .map((option) => option.textContent),
        ).toEqual(["Message 1 of 2: First question", "Message 2 of 2: Second question"]);
        expect(scrollRegion?.style.paddingLeft).toBe("40px");
      } finally {
        cleanup();
      }
    });

    test("shows the preview card above a dialog that holds the transcript", () => {
      const { cleanup } = renderWithMinimapFrame(twoUserMessages(), { inDialog: true });
      try {
        fireEvent.pointerEnter(screen.getByRole("listbox", { name: "User messages" }), {
          clientY: 6,
        });

        const card = document.querySelector('[data-slot="popover-content"]');
        expect(card?.closest('[data-slot="dialog-content"]')).not.toBeNull();
      } finally {
        cleanup();
      }
    });

    test("hides the minimap and its gutter when the setting is off", () => {
      const { view, scrollRegion, cleanup } = renderWithMinimapFrame(twoUserMessages(), {
        showConversationMinimap: false,
      });
      try {
        expect(view.queryByRole("listbox", { name: "User messages" })).toBeNull();
        expect(scrollRegion?.style.paddingLeft).toBe("");
      } finally {
        cleanup();
      }
    });

    test("shows the minimap from the first user message", () => {
      const { view, cleanup } = renderWithMinimapFrame([
        buildMessage("user", "Only question", { id: "user-1" }),
      ]);
      try {
        expect(view.getByRole("listbox", { name: "User messages" })).toBeDefined();
      } finally {
        cleanup();
      }
    });

    test("hides the minimap without a user message", () => {
      const { view, cleanup } = renderWithMinimapFrame([
        buildMessage("assistant", "Hello", { id: "assistant-1" }),
      ]);
      try {
        expect(view.queryByRole("listbox", { name: "User messages" })).toBeNull();
      } finally {
        cleanup();
      }
    });

    test("hides the minimap beside a narrow transcript", () => {
      const { view, scrollRegion, cleanup } = renderWithMinimapFrame(twoUserMessages(), {
        frameWidth: 500,
      });
      try {
        expect(view.queryByRole("listbox", { name: "User messages" })).toBeNull();
        expect(scrollRegion?.style.paddingLeft).toBe("");
      } finally {
        cleanup();
      }
    });

    test("keeps the transcript still when only the frame width changes", () => {
      const rectSpy = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
        () => new DOMRect(0, 0, 800, 600),
      );
      let commits = 0;
      const view = render(
        createElement(
          Profiler,
          {
            id: "minimap-width",
            onRender: () => {
              commits += 1;
            },
          },
          createElement(
            AgentChatSettingsProvider,
            { value: createChatSettingsFixture({ showConversationMinimap: true }) },
            createElement(AgentChatThreadComponent, {
              model: completeThreadModel({
                ...buildBaseModel(),
                transcript: buildSessionTranscript(buildSession({ messages: twoUserMessages() })),
              }),
            }),
          ),
        ),
      );
      try {
        const scrollRegion = document.querySelector<HTMLElement>(".agent-chat-scroll-region");
        const frame = scrollRegion?.parentElement;
        if (!scrollRegion || !frame) throw new Error("Missing the transcript frame");
        const frameObserver = [...mockResizeObserverControllers].find((controller) =>
          controller.observedElements.has(frame),
        );
        if (!frameObserver) throw new Error("Missing the transcript frame observer");
        expect(view.getByRole("listbox", { name: "User messages" })).toBeTruthy();

        // A panel drag changes the width at the same height, so the rail height does not change.
        const commitsBefore = commits;
        rectSpy.mockImplementation(() => new DOMRect(0, 0, 780, 600));
        act(() => frameObserver.callback([], frameObserver.observer));

        expect(commits).toBe(commitsBefore);
        expect(scrollRegion.style.paddingLeft).toBe("40px");
      } finally {
        view.unmount();
        rectSpy.mockRestore();
      }
    });
  });
});
