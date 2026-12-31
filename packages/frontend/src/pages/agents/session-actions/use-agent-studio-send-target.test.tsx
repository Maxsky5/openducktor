import { act } from "@testing-library/react";
import { catalogModel } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import type { AgentChatSendResult } from "@openducktor/frontend-core/sessions/send/agent-chat-send-result";
import { describe, expect, mock, test } from "bun:test";
import {
  GOAL_SLASH_COMMAND,
  MANUAL_SESSION_COMPACTION_SLASH_COMMAND,
  type ReusablePrompt,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import {
  type AgentChatComposerDraft,
  createComposerAttachment,
  createSlashCommandSegment,
  createTextSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { toReusablePromptSlashCommand } from "@openducktor/frontend-core/sessions/send/agent-chat-reusable-prompts";
import { agentStudioChatDraftScopeKey } from "@openducktor/frontend-core/sessions/composer/agent-studio-chat-draft";
import { toAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import { createBrowserAttachmentStager } from "@/lib/local-attachment-files";
import { useAgentChatSendForTarget } from "@openducktor/frontend-core/test-support/agent-chat-send-fixture";
import { AgentChatSendProviders } from "@openducktor/frontend-core/test-support/agent-chat-send-providers";
import type { AgentOperationsContextValue } from "@/types/state-slices";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import type { HostClient } from "@openducktor/host-client";
import { RemoteConnectionError } from "@openducktor/host-client/remote";
import { type PropsWithChildren, useMemo } from "react";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import {
  SessionStartWorkflowError,
  type RunSessionStartWorkflow,
} from "@openducktor/frontend-core/sessions/start/session-start-orchestration";
import type { SessionStartWorkflowResult } from "@openducktor/frontend-core/sessions/start/session-start-workflow";
import { createTaskCardFixture } from "../agent-studio-test-utils";
import { useAgentStudioSendTarget } from "./use-agent-studio-send-target";
import {
  TEST_RUNNER_ID,
  sessionIdentityFixture,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createAgentOperationsFixture } from "@openducktor/frontend-core/test-support/agent-operations-fixture";
import { createSessionSend } from "@openducktor/frontend-core/test-support/agent-message-send-fixture";

const selectedModelDescriptor: AgentModelCatalog["models"][number] = catalogModel(
  "openai",
  "OpenAI",
  "gpt-5",
  "GPT-5",
  {
    variants: ["default"],
    contextWindow: 200_000,
    outputLimit: 8_192,
    attachmentSupport: {
      image: false,
      audio: false,
      video: false,
      pdf: true,
    },
  },
);

type HookArgs = Parameters<typeof useAgentStudioSendTarget>[0] & {
  reusablePrompts: ReusablePrompt[];
  sendAgentMessage: AgentOperationsContextValue["sendAgentMessage"];
  isSessionWorking?: boolean;
  foregroundTurnActive?: boolean;
};

/** An Agent Studio chat: its send target with the shared send rules. */
const useTaskChatSend = ({
  reusablePrompts,
  sendAgentMessage,
  isSessionWorking = false,
  foregroundTurnActive,
  ...targetArgs
}: HookArgs) => {
  const send = useMemo(() => createSessionSend(sendAgentMessage), [sendAgentMessage]);
  return useAgentChatSendForTarget(useAgentStudioSendTarget(targetArgs), {
    identity: targetArgs.selectedSessionIdentity,
    draftRunnerId: TEST_RUNNER_ID,
    isSessionWorking,
    foregroundTurnActive,
    selectedModelDescriptor,
    draftRules: { reusablePrompts, supportsAttachments: true, sessionMentionScope: null },
    sendAgentMessage: send,
  });
};

type StagedLocalAttachment = Awaited<ReturnType<HostClient["workspaceStageLocalAttachment"]>>;

const createTaskHarness = (
  args: HookArgs,
  client: Partial<HostClient> = {},
  operations: Partial<AgentOperationsContextValue> = {},
) => {
  const host = createTestHostConnection({ client });
  const connection = createTestClientConnection({
    host,
    stageAttachment: createBrowserAttachmentStager(host.client),
  });
  const wrapper = ({ children }: PropsWithChildren) => (
    <ClientConnectionProvider connection={connection}>
      <AgentChatSendProviders operations={createAgentOperationsFixture(operations)}>
        {children}
      </AgentChatSendProviders>
    </ClientConnectionProvider>
  );
  return { ...createHookHarness(useTaskChatSend, args, { wrapper }), connection };
};

const createDraft = (text: string): AgentChatComposerDraft => ({
  segments: [createTextSegment(text)],
  attachments: [],
});

const createCompactionDraft = (): AgentChatComposerDraft => ({
  segments: [createSlashCommandSegment(MANUAL_SESSION_COMPACTION_SLASH_COMMAND)],
  attachments: [],
});

const createGoalDraft = (): AgentChatComposerDraft => ({
  segments: [
    createSlashCommandSegment({ ...GOAL_SLASH_COMMAND, hints: [...GOAL_SLASH_COMMAND.hints] }),
    createTextSegment(" Ship it"),
  ],
  attachments: [],
});

const compactReusablePrompt: ReusablePrompt = {
  id: "prompt-compact",
  name: "COMPACT",
  description: "Custom compact",
  content: "Start a new session by summarizing context",
};

const createCompactReusablePromptDraft = (): AgentChatComposerDraft => ({
  segments: [createSlashCommandSegment(toReusablePromptSlashCommand(compactReusablePrompt))],
  attachments: [],
});

const createAttachmentDraft = () => {
  const file = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
  return {
    segments: [createTextSegment("please review")],
    attachments: [
      createComposerAttachment(
        {
          name: "brief.pdf",
          kind: "pdf",
          mime: "application/pdf",
          file,
        },
        "attachment-1",
      ),
    ],
  } satisfies AgentChatComposerDraft;
};

const createSelectedSessionIdentity = (externalSessionId: string | null) =>
  externalSessionId ? sessionIdentityFixture(externalSessionId) : null;

const createBaseArgs = (): HookArgs => ({
  workspaceId: "workspace-1",
  taskId: "task-1",
  role: "spec",
  launchActionId: "spec_initial",
  selectionForNewSession: {
    runtimeKind: "opencode",
    providerId: "openai",
    modelId: "gpt-5",
  },
  selectedTask: createTaskCardFixture({ id: "task-1" }),
  canStartSession: true,
  startPreparedSession: async () => ({
    ...sessionIdentityFixture("session-new"),
    postStartActionError: null,
  }),
  scheduleQueryUpdate: () => {},
  selectedSessionIdentity: createSelectedSessionIdentity("session-existing"),
  isCatalogLoading: false,

  assertCanPrepareSession: () => {},
  agentStudioReady: true,
  reusablePrompts: [],
  isStarting: false,
  sendAgentMessage: async () => null,
});

describe("useAgentStudioSendTarget", () => {
  test.each([null, "session-existing"])(
    "waits for the model catalog only when Send starts a new task session (%s)",
    async (externalSessionId) => {
      const sendAgentMessage = mock(async () => null);
      const startPreparedSession = mock(createBaseArgs().startPreparedSession);
      const args = {
        ...createBaseArgs(),
        selectedSessionIdentity: createSelectedSessionIdentity(externalSessionId),
        isCatalogLoading: true,
        sendAgentMessage,
        startPreparedSession,
      };
      const harness = createTaskHarness(args);
      try {
        await harness.mount();
        await harness.run(async (state) => {
          expect(await state.onSend(createDraft("hello"), "default")).toBe(
            externalSessionId !== null,
          );
        });
        expect(startPreparedSession).not.toHaveBeenCalled();
        if (externalSessionId) {
          expect(sendAgentMessage).toHaveBeenCalledTimes(1);
        } else {
          expect(sendAgentMessage).not.toHaveBeenCalled();
          await harness.update({ ...args, isCatalogLoading: false });
          await harness.run(async (state) => {
            expect(await state.onSend(createDraft("hello"), "default")).toBe(true);
          });
          expect(startPreparedSession).toHaveBeenCalledTimes(1);
        }
      } finally {
        await harness.unmount();
      }
    },
  );

  test("checks the send policy after attachment staging", async () => {
    const staged = Promise.withResolvers<StagedLocalAttachment>();
    const stage = mock(() => staged.promise);
    let blocked = false;
    const send = mock(async () => null);
    const harness = createTaskHarness(
      {
        ...createBaseArgs(),
        assertCanPrepareSession: () => {
          if (blocked) throw new Error("Answer the blocking question before sending.");
        },
        sendAgentMessage: send,
      },
      { workspaceStageLocalAttachment: stage },
    );
    let pending!: Promise<unknown>;
    try {
      await harness.mount();
      await harness.run((state) => {
        pending = state.onSend(createAttachmentDraft(), "default").catch((cause) => cause);
      });
      await harness.waitFor(() => stage.mock.calls.length === 1);
      blocked = true;
      await harness.run(async () => {
        staged.resolve({ path: "/tmp/brief.pdf" });
        await pending;
      });
      expect(await pending).toEqual(
        expect.objectContaining({ message: "Answer the blocking question before sending." }),
      );
      expect(send).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("sends staged browser files even when the draft has a device path", async () => {
    const stage = mock<HostClient["workspaceStageLocalAttachment"]>(async ({ name }) => ({
      path: `/tmp/staged-${name}`,
    }));
    const sendAgentMessage = mock(async () => null);
    const scan = new File(["scan"], "scan.pdf", { type: "application/pdf" });
    const draft = createAttachmentDraft();
    const harness = createTaskHarness(
      { ...createBaseArgs(), sendAgentMessage },
      { workspaceStageLocalAttachment: stage },
    );

    await harness.mount();
    try {
      await harness.run(async (state) => {
        expect(
          await state.onSend(
            {
              ...draft,
              attachments: [
                ...draft.attachments,
                createComposerAttachment(
                  {
                    name: "scan.pdf",
                    kind: "pdf",
                    mime: "application/pdf",
                    path: "/device/scan.pdf",
                    file: scan,
                  },
                  "attachment-with-path",
                ),
              ],
            },
            "default",
          ),
        ).toBe(true);
      });
      expect(stage.mock.calls).toEqual([
        [
          {
            runnerId: TEST_RUNNER_ID,
            name: "brief.pdf",
            mime: "application/pdf",
            base64Data: "cGRm",
          },
        ],
        [
          {
            runnerId: TEST_RUNNER_ID,
            name: "scan.pdf",
            mime: "application/pdf",
            base64Data: "c2Nhbg==",
          },
        ],
      ]);
      expect(sendAgentMessage).toHaveBeenCalledTimes(1);
      expect(sendAgentMessage).toHaveBeenCalledWith(
        sessionIdentityFixture("session-existing"),
        [
          { kind: "text", text: "please review" },
          {
            kind: "attachment",
            attachment: {
              id: "attachment-1",
              name: "brief.pdf",
              kind: "pdf",
              mime: "application/pdf",
              path: "/tmp/staged-brief.pdf",
            },
          },
          {
            kind: "attachment",
            attachment: {
              id: "attachment-with-path",
              name: "scan.pdf",
              kind: "pdf",
              mime: "application/pdf",
              path: "/tmp/staged-scan.pdf",
            },
          },
        ],
        expect.objectContaining({ mode: "default", assertCanSubmit: expect.any(Function) }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("guard rejection does not start a session or send a message", async () => {
    const sendAgentMessage = mock(async () => null);
    const harness = createTaskHarness({
      ...createBaseArgs(),
      selectedSessionIdentity: createSelectedSessionIdentity(null),
      agentStudioReady: false,
      sendAgentMessage,
    });

    await harness.mount();
    await harness.run(async (state) => {
      await expect(state.onSend(createDraft("hello"), "default")).resolves.toBe(false);
    });

    expect(sendAgentMessage).not.toHaveBeenCalled();

    await harness.unmount();
  });

  test.each(["model", "runtime", "start policy"] as const)(
    "blocks first Send when %s is unavailable",
    async (missing) => {
      const runSessionStartWorkflow = mock(createBaseArgs().startPreparedSession);
      const args: HookArgs = {
        ...createBaseArgs(),
        selectedSessionIdentity: null,
        startPreparedSession: runSessionStartWorkflow,
      };
      if (missing === "model") args.selectionForNewSession = null;
      if (missing === "runtime")
        args.selectionForNewSession = { providerId: "openai", modelId: "gpt-5" };
      if (missing === "start policy") args.canStartSession = false;
      const harness = createTaskHarness(args);
      try {
        await harness.mount();
        await harness.run(async (state) => {
          expect(await state.onSend(createDraft("hello"), "default")).toBe(false);
        });
        expect(runSessionStartWorkflow).not.toHaveBeenCalled();
      } finally {
        await harness.unmount();
      }
    },
  );

  test.each([
    [createGoalDraft, "/goal requires an existing selected session."],
    [createCompactionDraft, "/compact requires an existing selected session."],
  ])("blocks a system command without a selected session: %#", async (createCommand, message) => {
    const sendAgentMessage = mock(async () => null);
    const runSessionStartWorkflow = mock(createBaseArgs().startPreparedSession);
    const harness = createTaskHarness({
      ...createBaseArgs(),
      selectedSessionIdentity: null,
      sendAgentMessage,
      startPreparedSession: runSessionStartWorkflow,
    });

    await harness.mount();
    await harness.run(async (state) => {
      await expect(state.onSend(createCommand(), "default")).rejects.toThrow(message);
    });

    expect(sendAgentMessage).not.toHaveBeenCalled();
    expect(runSessionStartWorkflow).not.toHaveBeenCalled();
    await harness.unmount();
  });

  test("sends system compaction to an existing Claude session only without attachments", async () => {
    const sendAgentMessage = mock(async () => null);
    const stage = mock(async () => ({ path: "/tmp/staged-brief.pdf" }));
    const claudeSession = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "claude-session",
      runtimeKind: "claude" as const,
      workingDirectory: "/repo/worktrees/claude-session",
    };
    const harness = createTaskHarness(
      { ...createBaseArgs(), selectedSessionIdentity: claudeSession, sendAgentMessage },
      { workspaceStageLocalAttachment: stage },
    );

    await harness.mount();
    await harness.run(async (state) => {
      const draft = {
        ...createCompactionDraft(),
        attachments: createAttachmentDraft().attachments,
      };
      expect(await state.onSend(draft, "default")).toBe(false);
    });
    expect(stage).not.toHaveBeenCalled();
    expect(sendAgentMessage).not.toHaveBeenCalled();

    await harness.run(async (state) => {
      expect(await state.onSend(createCompactionDraft(), "default")).toBe(true);
    });

    expect(sendAgentMessage).toHaveBeenCalledWith(
      claudeSession,
      [
        {
          kind: "slash_command",
          command: MANUAL_SESSION_COMPACTION_SLASH_COMMAND,
        },
      ],
      expect.objectContaining({ mode: "default", assertCanSubmit: expect.any(Function) }),
    );
    await harness.unmount();
  });

  test("reports a reserved custom compact prompt without starting a repository session", async () => {
    const sendAgentMessage = mock(async () => null);
    const harness = createTaskHarness({
      ...createBaseArgs(),
      reusablePrompts: [compactReusablePrompt],
      sendAgentMessage,
    });

    await harness.mount();
    await harness.run(async (state) => {
      await expect(state.onSend(createCompactReusablePromptDraft(), "default")).rejects.toThrow(
        "/compact is a reserved system slash command.",
      );
    });

    expect(sendAgentMessage).not.toHaveBeenCalled();
    await harness.unmount();
  });

  test("blocks duplicate first Sends until selection changes and allows later preparation", async () => {
    const sendAgentMessage = mock(async () => null);
    const launched = Promise.withResolvers<SessionStartWorkflowResult>();
    const runSessionStartWorkflow = mock<RunSessionStartWorkflow>(() => launched.promise);
    const scheduleQueryUpdate = mock(() => {});
    const initialArgs: HookArgs = {
      ...createBaseArgs(),
      selectedSessionIdentity: createSelectedSessionIdentity(null),
      sendAgentMessage,
      startPreparedSession: runSessionStartWorkflow,
      scheduleQueryUpdate,
    };
    const harness = createTaskHarness(initialArgs);

    let firstSend!: Promise<AgentChatSendResult>;
    try {
      await harness.mount();
      await harness.run(async (state) => {
        firstSend = state.onSend(createDraft("start"), "default");
        expect(await state.onSend(createDraft("duplicate"), "default")).toBe(false);
      });
      await harness.waitFor(() => runSessionStartWorkflow.mock.calls.length === 1);
      expect(scheduleQueryUpdate).not.toHaveBeenCalled();
      expect(sendAgentMessage).not.toHaveBeenCalled();
      expect(runSessionStartWorkflow).toHaveBeenCalledWith({
        request: {
          taskId: "task-1",
          role: "spec",
          launchActionId: "spec_initial",
          postStartAction: "send_message",
          parts: [{ kind: "text", text: "start" }],
          assertBeforeLaunch: expect.any(Function),
        },
        decision: { startMode: "fresh", selectedModel: initialArgs.selectionForNewSession },
        task: initialArgs.selectedTask,
        isCurrent: expect.any(Function),
      });
      await harness.run(async () => {
        launched.resolve({ ...sessionIdentityFixture("session-new"), postStartActionError: null });
        expect(await firstSend).toBe(true);
      });
      expect(scheduleQueryUpdate).toHaveBeenCalledWith({
        task: "task-1",
        session: "session-new",
        agent: "spec",
      });
      expect(sendAgentMessage).not.toHaveBeenCalled();
      await harness.run(async (state) => {
        expect(await state.onSend(createDraft("before selection"), "default")).toBe(false);
      });
      expect(runSessionStartWorkflow).toHaveBeenCalledTimes(1);
      await harness.update({
        ...initialArgs,
        selectedSessionIdentity: sessionIdentityFixture("session-new"),
      });
      await harness.update(initialArgs);
      runSessionStartWorkflow.mockResolvedValue({
        ...sessionIdentityFixture("session-newer"),
        postStartActionError: null,
      });
      await harness.run(async (state) => {
        expect(await state.onSend(createDraft("new preparation"), "default")).toBe(true);
      });
      expect(runSessionStartWorkflow).toHaveBeenCalledTimes(2);
      expect(sendAgentMessage).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test.each(["old session", "task", "task round trip"] as const)(
    "allows a new preparation after %s navigation before the launch replies",
    async (context) => {
      const launched = Promise.withResolvers<SessionStartWorkflowResult>();
      const runSessionStartWorkflow = mock<RunSessionStartWorkflow>(() => launched.promise);
      const scheduleQueryUpdate = mock(() => {});
      const args: HookArgs = {
        ...createBaseArgs(),
        selectedSessionIdentity: null,
        startPreparedSession: runSessionStartWorkflow,
        scheduleQueryUpdate,
      };
      const harness = createTaskHarness(args);
      let pending!: Promise<AgentChatSendResult>;
      try {
        await harness.mount();
        await harness.run((state) => {
          pending = state.onSend(createDraft("start"), "default");
        });
        await harness.waitFor(() => runSessionStartWorkflow.mock.calls.length === 1);
        const input = runSessionStartWorkflow.mock.calls[0]?.[0];
        expect(input?.isCurrent?.()).toBe(true);
        expect(() => input?.request.assertBeforeLaunch?.()).not.toThrow();
        const nextArgs = { ...args };
        if (context === "old session")
          nextArgs.selectedSessionIdentity = sessionIdentityFixture("session-existing");
        else nextArgs.taskId = "task-2";
        await harness.update(nextArgs);
        if (context === "task round trip") await harness.update(args);
        expect(input?.isCurrent?.()).toBe(false);
        expect(() => input?.request.assertBeforeLaunch?.()).toThrow(
          "The original session is no longer selected.",
        );
        await harness.run(async () => {
          launched.resolve({
            ...sessionIdentityFixture("session-new"),
            postStartActionError: null,
          });
          expect(await pending).toBe(true);
        });
        expect(scheduleQueryUpdate).not.toHaveBeenCalled();
        if (context !== "task round trip") await harness.update(args);
        runSessionStartWorkflow.mockResolvedValue({
          ...sessionIdentityFixture("session-newer"),
          postStartActionError: null,
        });
        await harness.run(async (state) => {
          expect(await state.onSend(createDraft("new preparation"), "default")).toBe(true);
        });
        expect(runSessionStartWorkflow).toHaveBeenCalledTimes(2);
        expect(scheduleQueryUpdate).toHaveBeenCalledWith({
          task: "task-1",
          session: "session-newer",
          agent: "spec",
        });
      } finally {
        await harness.unmount();
      }
    },
  );

  test.each([
    { name: "a new effort", change: { variant: "high" }, isGiven: true },
    {
      name: "an effort of its file upload",
      change: { variant: "high" },
      isGiven: true,
      duringUpload: true,
    },
    {
      name: "an effort chosen after the page opened again",
      change: { variant: "high" },
      isGiven: true,
      leavesPage: true,
    },
    { name: "a model of another runtime", change: { runtimeKind: "claude" }, isGiven: false },
    { name: "the same model", change: {}, isGiven: false },
  ] as const)(
    "the started session gets $name for its next message",
    async ({ change, isGiven, ...example }) => {
      const duringUpload = "duringUpload" in example;
      const staged = Promise.withResolvers<StagedLocalAttachment>();
      const stage = mock(() => staged.promise);
      const launched = Promise.withResolvers<SessionStartWorkflowResult>();
      const startPreparedSession = mock<RunSessionStartWorkflow>(() => launched.promise);
      const updateAgentSessionModel = mock<AgentOperationsContextValue["updateAgentSessionModel"]>(
        async () => {},
      );
      const args: HookArgs = {
        ...createBaseArgs(),
        selectedSessionIdentity: null,
        startPreparedSession,
      };
      const harness = createTaskHarness(
        args,
        { workspaceStageLocalAttachment: stage },
        { updateAgentSessionModel },
      );
      const sent = args.selectionForNewSession;
      if (!sent) throw new Error("Expected a model for the new session.");
      try {
        await harness.mount();
        let pending!: Promise<AgentChatSendResult>;
        await harness.run((state) => {
          const draft = duringUpload ? createAttachmentDraft() : createDraft("start");
          pending = state.onSend(draft, "default");
        });
        await harness.waitFor(
          () => (duringUpload ? stage : startPreparedSession).mock.calls.length === 1,
        );
        // The start is on the connection, so any view of the chat can choose the next model.
        if ("leavesPage" in example) await harness.unmount();
        const chatKey = agentStudioChatDraftScopeKey(args.workspaceId, {
          taskId: args.taskId,
          role: args.role,
          session: null,
        });
        const { chatStarts } = harness.connection;
        expect(chatStarts.get(chatKey)?.model).toEqual(sent);
        chatStarts.chooseModel(chatKey, { ...sent, ...change });
        if (duringUpload) {
          await harness.run(() => staged.resolve({ path: "/tmp/brief.pdf" }));
          await harness.waitFor(() => startPreparedSession.mock.calls.length === 1);
        }
        if (!("leavesPage" in example)) await harness.update({ ...args, role: "planner" });
        expect(updateAgentSessionModel).not.toHaveBeenCalled();
        const session = { ...sessionIdentityFixture("session-new"), postStartActionError: null };
        await act(async () => {
          launched.resolve(session);
          await pending;
        });
        expect(chatStarts.get(chatKey)).toBeNull();
        expect(startPreparedSession.mock.calls[0]?.[0].decision).toMatchObject({
          selectedModel: sent,
        });
        expect(updateAgentSessionModel.mock.calls).toEqual(
          isGiven ? [[session, { ...sent, ...change }]] : [],
        );
      } finally {
        if (!("leavesPage" in example)) await harness.unmount();
      }
    },
  );

  test("keeps a completed launch guard in its own context", async () => {
    const launched = Promise.withResolvers<SessionStartWorkflowResult>();
    const runSessionStartWorkflow = mock<RunSessionStartWorkflow>((input) =>
      input.request.taskId === "task-1"
        ? launched.promise
        : Promise.resolve({
            ...sessionIdentityFixture("session-newer"),
            postStartActionError: null,
          }),
    );
    const scheduleQueryUpdate = mock(() => {});
    const args: HookArgs = {
      ...createBaseArgs(),
      selectedSessionIdentity: null,
      startPreparedSession: runSessionStartWorkflow,
      scheduleQueryUpdate,
    };
    const harness = createTaskHarness(args);
    let pending!: Promise<AgentChatSendResult>;
    try {
      await harness.mount();
      await harness.run((state) => {
        pending = state.onSend(createDraft("first task"), "default");
      });
      await harness.waitFor(() => runSessionStartWorkflow.mock.calls.length === 1);
      await harness.update({ ...args, taskId: "task-2" });
      await harness.run(async (state) => {
        expect(await state.onSend(createDraft("second task"), "default")).toBe(true);
      });
      await harness.run(async () => {
        launched.resolve({ ...sessionIdentityFixture("session-new"), postStartActionError: null });
        expect(await pending).toBe(true);
      });
      await harness.run(async (state) => {
        expect(await state.onSend(createDraft("duplicate"), "default")).toBe(false);
      });
      expect(runSessionStartWorkflow).toHaveBeenCalledTimes(2);
      expect(scheduleQueryUpdate).toHaveBeenCalledTimes(1);
      expect(scheduleQueryUpdate).toHaveBeenCalledWith({
        task: "task-2",
        session: "session-newer",
        agent: "spec",
      });
      await harness.update({
        ...args,
        taskId: "task-3",
        selectedTask: createTaskCardFixture({ id: "task-3" }),
      });
      expect(harness.getLatest().canSend).toBe(true);
    } finally {
      await harness.unmount();
    }
  });

  test("the next message goes to the started session when the user looks at another role", async () => {
    const launched = Promise.withResolvers<SessionStartWorkflowResult>();
    const startPreparedSession = mock<RunSessionStartWorkflow>(() => launched.promise);
    const args: HookArgs = {
      ...createBaseArgs(),
      selectedSessionIdentity: null,
      startPreparedSession,
    };
    const harness = createTaskHarness(args);
    try {
      await harness.mount();
      let pending!: Promise<AgentChatSendResult>;
      await harness.run((state) => {
        pending = state.onSend(createDraft("start"), "default");
      });
      await harness.waitFor(() => startPreparedSession.mock.calls.length === 1);
      const { taskId, role } = args;
      const workspaceId = "workspace-1";
      const { chat } = harness.connection.drafts;
      const newChat = agentStudioChatDraftScopeKey(workspaceId, { taskId, role, session: null });
      const next = createAttachmentDraft();
      chat.set(chat.openMemoryDraft(workspaceId, newChat), taskId, next);
      await harness.update({
        ...args,
        role: "planner",
        selectedSessionIdentity: sessionIdentityFixture("session-planner"),
      });

      const session = { ...sessionIdentityFixture("session-new"), postStartActionError: null };
      await harness.run(async () => {
        launched.resolve(session);
        expect(await pending).toBe(true);
      });

      const draftOf = (identity: AgentSessionIdentity) =>
        chat.hydrate({ workspaceId, ...toAgentSessionIdentity(identity) }, taskId);
      expect(draftOf(session)).toEqual(next);
      expect(draftOf(sessionIdentityFixture("session-planner")).attachments).toEqual([]);
      expect(chat.hydrate(chat.openMemoryDraft(workspaceId, newChat), taskId).attachments).toEqual(
        [],
      );
    } finally {
      await harness.unmount();
    }
  });

  test("a page that opens again shows the first message of the running start", async () => {
    const launched = Promise.withResolvers<SessionStartWorkflowResult>();
    const startPreparedSession = mock<RunSessionStartWorkflow>(() => launched.promise);
    const harness = createTaskHarness({
      ...createBaseArgs(),
      selectedSessionIdentity: null,
      startPreparedSession,
    });
    const first = createDraft("start");
    let pending!: Promise<AgentChatSendResult>;
    await harness.mount();
    await harness.run((state) => {
      pending = state.onSend(first, "default");
    });
    await harness.waitFor(() => startPreparedSession.mock.calls.length === 1);
    await harness.unmount();
    await harness.mount();
    try {
      expect(harness.getLatest().pendingFirstMessage).toBe(first);
      await harness.run(async (state) => {
        expect(await state.onSend(createDraft("duplicate"), "default")).toBe(false);
      });
      await harness.run(async () => {
        launched.resolve({ ...sessionIdentityFixture("session-new"), postStartActionError: null });
        await pending;
      });
      expect(harness.getLatest().pendingFirstMessage).toBeNull();
      expect(startPreparedSession).toHaveBeenCalledTimes(1);
    } finally {
      await harness.unmount();
    }
  });

  test("a session that the page opens before the launch reply takes the next message", async () => {
    const launched = Promise.withResolvers<SessionStartWorkflowResult>();
    const startPreparedSession = mock<RunSessionStartWorkflow>(() => launched.promise);
    const args = { ...createBaseArgs(), selectedSessionIdentity: null, startPreparedSession };
    const harness = createTaskHarness(args);
    const { taskId } = args;
    const role = "spec";
    const workspaceId = "workspace-1";
    const session = sessionIdentityFixture("session-new");
    const { startupAttempts, drafts } = harness.connection;
    try {
      await harness.mount();
      let pending!: Promise<AgentChatSendResult>;
      const first = createDraft("start");
      await harness.run((state) => {
        pending = state.onSend(first, "default");
      });
      await harness.waitFor(() => startPreparedSession.mock.calls.length === 1);
      const newChat = agentStudioChatDraftScopeKey(workspaceId, { taskId, role, session: null });
      const next = createAttachmentDraft();
      drafts.chat.set(drafts.chat.openMemoryDraft(workspaceId, newChat), taskId, next);

      await harness.run(() => {
        const id = startupAttempts.begin({
          origin: { workspaceId, runnerId: TEST_RUNNER_ID, scope: { kind: "task", taskId, role } },
          label: "Start session",
          presentation: "inline",
        });
        startupAttempts.setSaved(id, {
          state: "saved",
          target: {
            kind: "task",
            record: {
              ...session,
              role: "spec",
              startedAt: "2026-10-08T10:00:00.000Z",
              selectedModel: null,
            },
          },
        });
      });
      await harness.update({ ...args, selectedSessionIdentity: session });
      const sessionDraft = { workspaceId, ...toAgentSessionIdentity(session) };
      expect(drafts.chat.hydrate(sessionDraft, taskId)).toBe(next);
      expect(harness.getLatest().pendingFirstMessage).toBe(first);

      await harness.run(async () => {
        launched.resolve({ ...session, postStartActionError: null });
        expect(await pending).toBe(true);
      });
      expect(drafts.chat.hydrate(sessionDraft, taskId)).toBe(next);
      expect(harness.getLatest().pendingFirstMessage).toBe(first);
    } finally {
      await harness.unmount();
    }
  });

  test("consumes the first draft after a launch error with unknown delivery", async () => {
    const sendAgentMessage = mock(async () => null);
    const workflow: SessionStartWorkflowResult = {
      ...sessionIdentityFixture("session-new"),
      postStartActionError: new Error("Inspect the session before sending again."),
    };
    const runSessionStartWorkflow = mock<RunSessionStartWorkflow>(async () => workflow);
    const harness = createTaskHarness({
      ...createBaseArgs(),
      selectedSessionIdentity: null,
      startPreparedSession: runSessionStartWorkflow,
      sendAgentMessage,
    });
    try {
      await harness.mount();
      await harness.run(async (state) => {
        expect(await state.onSend(createDraft("start"), "default")).toBe(true);
      });
      await harness.run(async (state) => {
        expect(await state.onSend(createDraft("duplicate"), "default")).toBe(false);
      });
      expect(runSessionStartWorkflow).toHaveBeenCalledTimes(1);
      expect(sendAgentMessage).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test.each(["outcome_unknown", "connection_expired"] as const)(
    "retries a rejected first launch only when its admission is known: %s",
    async (code) => {
      const error = new SessionStartWorkflowError(
        new RemoteConnectionError({
          code,
          message: "The remote launch did not return.",
          nextAction: "Read current host state before sending again.",
        }),
      );
      const runSessionStartWorkflow = mock<RunSessionStartWorkflow>(async () => {
        throw error;
      });
      const args: HookArgs = {
        ...createBaseArgs(),
        selectedSessionIdentity: null,
        startPreparedSession: runSessionStartWorkflow,
      };
      const harness = createTaskHarness(args);
      try {
        await harness.mount();
        await harness.run(async (state) => {
          await expect(state.onSend(createDraft("start"), "default")).rejects.toBe(error);
        });
        await harness.update({ ...args, agentStudioReady: false });
        await harness.update(args);
        await harness.update({ ...args, taskId: "task-2" });
        await harness.update(args);
        await harness.update({ ...args, role: "planner" });
        await harness.update(args);
        await harness.run(async (state) => {
          const retry = state.onSend(createDraft("start"), "default");
          if (code === "outcome_unknown") await expect(retry).resolves.toBe(false);
          else await expect(retry).rejects.toBe(error);
        });
        expect(runSessionStartWorkflow).toHaveBeenCalledTimes(code === "outcome_unknown" ? 1 : 2);
      } finally {
        await harness.unmount();
      }
    },
  );

  test("blocks sends while the selected session model is not sendable", async () => {
    const sendAgentMessage = mock(async () => null);
    const harness = createTaskHarness({
      ...createBaseArgs(),
      assertCanPrepareSession: () => {
        throw new Error("No valid model is available");
      },
      sendAgentMessage,
    });

    await harness.mount();
    await harness.run(async (state) => {
      await expect(state.onSend(createDraft("hello"), "default")).rejects.toThrow("No valid model");
    });

    expect(sendAgentMessage).not.toHaveBeenCalled();

    await harness.unmount();
  });

  test("allows sending in a different active context while another context is unresolved", async () => {
    const firstSendDeferred = Promise.withResolvers<void>();
    const sendAgentMessage = mock((session: AgentSessionIdentity) => {
      if (session.externalSessionId === "session-existing") {
        return firstSendDeferred.promise.then(() => null);
      }
      return Promise.resolve(null);
    });

    const harness = createTaskHarness({
      ...createBaseArgs(),
      sendAgentMessage,
    });

    await harness.mount();
    let firstSend: Promise<AgentChatSendResult> | undefined;
    await harness.run((state) => {
      firstSend = state.onSend(createDraft("first"), "default");
    });
    await harness.waitFor(() => sendAgentMessage.mock.calls.length === 1);

    await harness.update({
      ...createBaseArgs(),
      selectedSessionIdentity: createSelectedSessionIdentity("session-other"),
      sendAgentMessage,
    });

    await harness.run(async (state) => {
      await expect(state.onSend(createDraft("second"), "default")).resolves.toBe(true);
    });

    await harness.run(async () => {
      firstSendDeferred.resolve();
      await expect(firstSend).resolves.toBe(true);
    });

    expect(sendAgentMessage).toHaveBeenCalledTimes(2);
    expect(sendAgentMessage).toHaveBeenCalledWith(
      sessionIdentityFixture("session-existing"),
      [{ kind: "text", text: "first" }],
      expect.objectContaining({ mode: "default", assertCanSubmit: expect.any(Function) }),
    );
    expect(sendAgentMessage).toHaveBeenCalledWith(
      sessionIdentityFixture("session-other"),
      [{ kind: "text", text: "second" }],
      expect.objectContaining({ mode: "default", assertCanSubmit: expect.any(Function) }),
    );

    await harness.unmount();
  });

  test.each(["workspace", "task", "role"] as const)(
    "cancels staged submission after a %s switch",
    async (context) => {
      const staged = Promise.withResolvers<StagedLocalAttachment>();
      const stage = mock(() => staged.promise);
      const sendAgentMessage = mock(async () => null);
      const runSessionStartWorkflow = mock(createBaseArgs().startPreparedSession);
      const args: HookArgs = {
        ...createBaseArgs(),
        selectedSessionIdentity: null,
        startPreparedSession: runSessionStartWorkflow,
        sendAgentMessage,
      };
      const harness = createTaskHarness(args, { workspaceStageLocalAttachment: stage });
      let submitted!: Promise<AgentChatSendResult>;
      try {
        await harness.mount();
        await harness.run((state) => {
          submitted = state.onSend(createAttachmentDraft(), "default");
        });
        await harness.waitFor(() => stage.mock.calls.length === 1);
        const nextArgs: HookArgs = { ...args };
        if (context === "workspace") nextArgs.workspaceId = "workspace-2";
        if (context === "task") nextArgs.taskId = "task-2";
        if (context === "role") nextArgs.role = "planner";
        await harness.update(nextArgs);
        await harness.run(async () => {
          staged.resolve({ path: "/tmp/brief.pdf" });
          expect(await submitted).toBe(false);
        });
        expect(stage).toHaveBeenCalledTimes(1);
        expect(sendAgentMessage).not.toHaveBeenCalled();
        expect(runSessionStartWorkflow).not.toHaveBeenCalled();
      } finally {
        await harness.unmount();
      }
    },
  );

  test("allows active-turn steering when next-turn speed is blocked while blocking new turns", async () => {
    const sendAgentMessage = mock(async () => null);
    const activeSession = sessionIdentityFixture("session-running");
    const harness = createTaskHarness({
      ...createBaseArgs(),
      selectedSessionIdentity: activeSession,
      speedBlockedReason: "Fast mode requires an active plan.",
      isSessionWorking: true,
      foregroundTurnActive: true,
      sendAgentMessage,
    });

    try {
      await harness.mount();
      expect(harness.getLatest().canSend).toBe(true);
      await harness.run(async (state) => {
        expect(await state.onSend(createDraft("queue next"), "default")).toBe(false);
        expect(await state.onSend(createDraft("steer running"), "steer")).toBe(true);
      });
      expect(sendAgentMessage).toHaveBeenCalledTimes(1);
      expect(sendAgentMessage).toHaveBeenCalledWith(
        activeSession,
        [{ kind: "text", text: "steer running" }],
        expect.objectContaining({ mode: "steer", assertCanSubmit: expect.any(Function) }),
      );

      await harness.update({
        ...createBaseArgs(),
        selectedSessionIdentity: activeSession,
        speedBlockedReason: "Fast mode requires an active plan.",
        isSessionWorking: false,
        foregroundTurnActive: false,
        sendAgentMessage,
      });
      expect(harness.getLatest().canSend).toBe(false);
      await harness.run(async (state) => {
        expect(await state.onSend(createDraft("idle steer"), "steer")).toBe(false);
      });
      expect(sendAgentMessage).toHaveBeenCalledTimes(1);
    } finally {
      await harness.unmount();
    }
  });
});
