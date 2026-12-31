import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import {
  type AgentMessageQueueAction,
  type AgentMessageSubmitMode,
  appendWorkflowEditorContext,
  GOAL_SLASH_COMMAND,
} from "@openducktor/contracts";
import { act, renderHook } from "@testing-library/react";
import type { PropsWithChildren, ReactElement } from "react";
import type { AgentModelCatalog, AgentUserMessagePart } from "@openducktor/core";
import {
  type AgentChatComposerDraft,
  createComposerAttachment,
  createSlashCommandSegment,
  createTextSegment,
} from "../../drafts/agent-chat-composer-draft";
import type { AttachmentStager } from "../../platform/device-file";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { createAgentMessageQueuesStore } from "../agent-message-queues-store";
import {
  catalogModel,
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
} from "../../test-support/shared-test-fixtures";
import type { AgentChatSendResult } from "./agent-chat-send-result";
import type {
  AgentChatMessage,
  AgentMessageSendOptions,
  AgentMessageSendReceipt,
  AgentSessionIdentity,
} from "../../types/agent-orchestrator";
import { useAgentChatSendForTarget } from "../../test-support/agent-chat-send-fixture";
import { AgentChatSendProviders } from "../../test-support/agent-chat-send-providers";
import { createAgentMessageQueueSnapshot } from "../../test-support/agent-message-send-fixture";
import { createAgentOperationsFixture } from "../../test-support/agent-operations-fixture";
import type { AgentChatResolvedTarget, AgentChatSendTarget } from "./use-agent-chat-send";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";

const SESSION: AgentSessionIdentity = {
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "opencode",
  workingDirectory: "/repo/worktree",
  externalSessionId: "session-1",
};

const NO_FILES = { image: false, audio: false, video: false, pdf: false };

const PDF_MODEL: AgentModelCatalog["models"][number] = catalogModel(
  "openai",
  "OpenAI",
  "gpt-5",
  "GPT-5",
  { attachmentSupport: { ...NO_FILES, pdf: true } },
);

const MODEL_CATALOG: AgentModelCatalog = { models: [PDF_MODEL], defaultModelsByProvider: {} };

const textDraft = (text: string): AgentChatComposerDraft => ({
  segments: [createTextSegment(text)],
  attachments: [],
});

const attachmentDraft = (): AgentChatComposerDraft => ({
  segments: [createTextSegment("please review")],
  attachments: [
    createComposerAttachment(
      {
        name: "brief.pdf",
        kind: "pdf",
        mime: "application/pdf",
        file: new File(["pdf"], "brief.pdf", { type: "application/pdf" }),
      },
      "attachment-1",
    ),
  ],
});

/** One queued follow-up with the submission ID "submission-follow-up". */
const queuedFollowUp = () =>
  createAgentMessageQueueSnapshot({
    target: {
      workspaceId: "workspace-1",
      ...SESSION,
      sessionScope: { kind: "repository", workspaceId: "workspace-1" },
    },
    texts: ["follow-up"],
  });

const userMessageWithModel = (modelId: string): AgentChatMessage => ({
  id: `user-${modelId}`,
  role: "user",
  content: "Start",
  timestamp: "2026-10-08T10:00:00.000Z",
  meta: { kind: "user", state: "read", providerId: "openai", modelId },
});

type TargetProps = Pick<AgentChatSendTarget, "resolve" | "onFailure"> & {
  canSend: boolean;
  capture?: AgentChatSendTarget["capture"];
};

type HookProps = Parameters<typeof useAgentChatSendForTarget>[1] & { target: TargetProps };

/** A chat whose target is the test session, so the shared send rules run alone. */
const useTestChatSend = ({
  target: { canSend, capture = () => () => true, ...target },
  ...props
}: HookProps) => {
  return useAgentChatSendForTarget(
    {
      ...target,
      capture,
      newChat: { key: "new-chat", model: null },
      canSend: () => canSend,
    },
    props,
  );
};

const existingSession = async (): Promise<AgentChatResolvedTarget> => ({
  identity: SESSION,
});

const stageBriefOnHost: AttachmentStager = async () => "/staged/brief.pdf";

const renderChatSend = (
  initialProps: Partial<HookProps> = {},
  {
    runtimeVersion = "2.0.24",
    workProfileVersion,
    stageAttachment,
  }: {
    /** The version of the default profile. */
    runtimeVersion?: string | null;
    /** The version of the named profile "work". Without it, the host has no such profile. */
    workProfileVersion?: string | null | undefined;
    stageAttachment?: AttachmentStager;
  } = {},
) => {
  const manageAgentMessageQueue = mock(
    async (_session: AgentSessionIdentity, _action: AgentMessageQueueAction) => {},
  );
  const delivered: { parts: AgentUserMessagePart[]; mode: AgentMessageSubmitMode | undefined }[] =
    [];
  // The session shows the message first and prepares its parts for the host after that.
  const sendAgentMessage = mock(
    async (
      session: AgentSessionIdentity,
      shownParts: AgentUserMessagePart[],
      options?: AgentMessageSendOptions,
    ): Promise<AgentMessageSendReceipt | null> => {
      const parts = options?.prepareParts ? await options.prepareParts() : shownParts;
      if (!parts) return null;
      delivered.push({ parts, mode: options?.mode });
      return { outcome: "queued", recipient: session };
    },
  );
  const operations = createAgentOperationsFixture({ manageAgentMessageQueue, sendAgentMessage });
  const runtimeStatus = createHostRuntimeStatusContextValue({
    statusByKind: {
      opencode: createHostRuntimeStatusFixture({ kind: "opencode", version: runtimeVersion }),
    },
    profilesById:
      workProfileVersion === undefined
        ? {}
        : {
            work: {
              id: "work",
              runtimeKind: "opencode",
              name: "Work",
              removed: false,
              revision: 1,
              status: createHostRuntimeStatusFixture({ version: workProfileVersion }),
            },
          },
  });
  const queues = createAgentMessageQueuesStore();
  const connection = createTestClientConnection(stageAttachment ? { stageAttachment } : {});
  const wrapper = ({ children }: PropsWithChildren): ReactElement => (
    <ClientConnectionProvider connection={connection}>
      <AgentChatSendProviders operations={operations} runtimeStatus={runtimeStatus} queues={queues}>
        {children}
      </AgentChatSendProviders>
    </ClientConnectionProvider>
  );
  const view = renderHook((props: HookProps) => useTestChatSend(props), {
    wrapper,
    initialProps: {
      identity: SESSION,
      modelCatalog: MODEL_CATALOG,
      selectedModelDescriptor: PDF_MODEL,
      target: { canSend: true, resolve: existingSession },
      ...initialProps,
    },
  });
  return { view, queues, manageAgentMessageQueue, sendAgentMessage, delivered };
};

describe("useAgentChatSend", () => {
  test("reads the queue of the session and follows queue updates", () => {
    const { view, queues } = renderChatSend();
    try {
      expect(view.result.current.messageQueue?.queue).toBeNull();
      act(() => queues.apply(queuedFollowUp()));
      expect(view.result.current.messageQueue?.queue).toEqual(queuedFollowUp());
    } finally {
      view.unmount();
    }
  });

  test("sends queue actions and saves an edit with the content rules of a new message", async () => {
    const { view, queues, manageAgentMessageQueue } = renderChatSend();
    try {
      act(() => queues.apply(queuedFollowUp()));
      const messageQueue = view.result.current.messageQueue;
      if (!messageQueue) throw new Error("Expected a queue model for the session.");
      await messageQueue.onAction({ kind: "steer", submissionId: "submission-follow-up" });
      const edit = { submissionId: "submission-follow-up", editId: "edit-1" };
      await messageQueue.onSaveEdit(edit, textDraft("Edited"));
      await expect(messageQueue.onSaveEdit(edit, textDraft("   "))).rejects.toThrow(
        "The edited message is empty",
      );

      expect(manageAgentMessageQueue.mock.calls).toEqual([
        [SESSION, { kind: "steer", submissionId: "submission-follow-up" }],
        [
          SESSION,
          {
            kind: "save_edit",
            submissionId: "submission-follow-up",
            editId: "edit-1",
            parts: [{ kind: "text", text: "Edited" }],
          },
        ],
      ]);
    } finally {
      view.unmount();
    }
  });

  test("keeps the open workflow of a workflow editor chat message after an edit", async () => {
    const context = {
      workflowId: "bug-fix",
      name: "Bug fix",
      source: "custom" as const,
      hasDraft: true,
      version: null,
    };
    const text = appendWorkflowEditorContext("follow-up", context);
    const submissionId = `submission-${text}`;
    const { view, queues, manageAgentMessageQueue } = renderChatSend();
    try {
      act(() =>
        queues.apply(
          createAgentMessageQueueSnapshot({
            target: {
              workspaceId: "workspace-1",
              ...SESSION,
              sessionScope: { kind: "repository", workspaceId: "workspace-1" },
            },
            texts: [text],
          }),
        ),
      );
      const messageQueue = view.result.current.messageQueue;
      if (!messageQueue) throw new Error("Expected a queue model for the session.");
      await messageQueue.onSaveEdit({ submissionId, editId: "edit-1" }, textDraft("Edited"));

      expect(manageAgentMessageQueue.mock.calls[0]?.[1]).toEqual({
        kind: "save_edit",
        submissionId,
        editId: "edit-1",
        parts: [{ kind: "text", text: appendWorkflowEditorContext("Edited", context) }],
      });
    } finally {
      view.unmount();
    }
  });

  test("saves an edit of the workflow editor chat with the workflow that is open now", async () => {
    const { view, queues, manageAgentMessageQueue } = renderChatSend({
      decorateParts: (parts) => [...parts, { kind: "text", text: "<open workflow>" }],
    });
    try {
      act(() => queues.apply(queuedFollowUp()));
      const messageQueue = view.result.current.messageQueue;
      if (!messageQueue) throw new Error("Expected a queue model for the session.");
      await messageQueue.onSaveEdit(
        { submissionId: "submission-follow-up", editId: "edit-1" },
        textDraft("Edited"),
      );

      expect(manageAgentMessageQueue.mock.calls[0]?.[1]).toEqual({
        kind: "save_edit",
        submissionId: "submission-follow-up",
        editId: "edit-1",
        parts: [
          { kind: "text", text: "Edited" },
          { kind: "text", text: "<open workflow>" },
        ],
      });
    } finally {
      view.unmount();
    }
  });

  test("checks an edited attachment against the current session model", async () => {
    const captured = renderChatSend({}, { stageAttachment: stageBriefOnHost });
    const textOnly = renderChatSend(
      {
        modelCatalog: { ...MODEL_CATALOG, models: [{ ...PDF_MODEL, attachmentSupport: NO_FILES }] },
        selectedModelDescriptor: { ...PDF_MODEL, attachmentSupport: NO_FILES },
      },
      { stageAttachment: stageBriefOnHost },
    );
    try {
      act(() => captured.queues.apply(queuedFollowUp()));
      act(() => textOnly.queues.apply(queuedFollowUp()));
      const edit = { submissionId: "submission-follow-up", editId: "edit-1" };

      await captured.view.result.current.messageQueue?.onSaveEdit(edit, attachmentDraft());
      await expect(
        textOnly.view.result.current.messageQueue?.onSaveEdit(edit, attachmentDraft()),
      ).rejects.toThrow("The edited message is empty");

      expect(captured.manageAgentMessageQueue.mock.calls[0]?.[1]).toMatchObject({
        kind: "save_edit",
        parts: [
          { kind: "text", text: "please review" },
          {
            kind: "attachment",
            attachment: expect.objectContaining({ path: "/staged/brief.pdf" }),
          },
        ],
      });
      expect(textOnly.manageAgentMessageQueue).not.toHaveBeenCalled();
    } finally {
      captured.view.unmount();
      textOnly.view.unmount();
    }
  });

  test("allows steering only on a runtime version that supports it", () => {
    const supported = renderChatSend();
    const outdated = renderChatSend({}, { runtimeVersion: "1.0.0" });
    const unknown = renderChatSend({}, { runtimeVersion: null });
    const missingDescriptor = renderChatSend({ runtimeDescriptor: null });
    try {
      expect(supported.view.result.current.steerBlockedReason).toBeNull();
      expect(outdated.view.result.current.steerBlockedReason).toBe(
        "OpenCode 1.0.0 cannot steer running work. Update OpenCode to 2.0.24 or later.",
      );
      expect(unknown.view.result.current.steerBlockedReason).toBe(
        "OpenDucktor cannot read the OpenCode version. Steering needs OpenCode 2.0.24 or later.",
      );
      expect(missingDescriptor.view.result.current.steerBlockedReason).toBe(
        "The selected runtime is unavailable. Recheck runtime settings.",
      );
    } finally {
      supported.view.unmount();
      outdated.view.unmount();
      unknown.view.unmount();
      missingDescriptor.view.unmount();
    }
  });

  describe("sends", () => {
    test("rejects a stale recipient before staging its attachment", async () => {
      const stageAttachment = mock(stageBriefOnHost);
      const { view, sendAgentMessage } = renderChatSend(
        { target: { canSend: true, capture: () => () => false, resolve: existingSession } },
        { stageAttachment },
      );
      try {
        await act(async () => {
          expect(await view.result.current.onSend(attachmentDraft(), "default")).toBe(false);
        });
        expect(stageAttachment).not.toHaveBeenCalled();
        expect(sendAgentMessage).not.toHaveBeenCalled();
      } finally {
        view.unmount();
      }
    });

    test("refuses a send while the chat or the input cannot take it", async () => {
      const blocked = [
        renderChatSend({
          target: { canSend: false, resolve: existingSession },
        }),
        renderChatSend({ isWaitingInput: true }),
      ];
      try {
        for (const { view, sendAgentMessage } of blocked) {
          expect(await view.result.current.onSend(textDraft("Hello"), "default")).toBe(false);
          expect(sendAgentMessage).not.toHaveBeenCalled();
        }
      } finally {
        for (const { view } of blocked) view.unmount();
      }
    });

    test("lets an existing queueing session take a second send with its mode while the first waits", async () => {
      const firstSettles = Promise.withResolvers<void>();
      const { view, sendAgentMessage, delivered } = renderChatSend();
      sendAgentMessage.mockImplementationOnce(async (session) => {
        await firstSettles.promise;
        return { outcome: "queued", recipient: session };
      });
      try {
        let first!: Promise<AgentChatSendResult>;
        act(() => {
          first = view.result.current.onSend(textDraft("First"), "default");
        });
        await act(async () => {
          expect(await view.result.current.onSend(textDraft("Second"), "steer")).toBe(true);
        });
        await act(async () => {
          firstSettles.resolve();
          expect(await first).toBe(true);
        });

        expect(sendAgentMessage.mock.calls.map(([, parts]) => parts)).toEqual([
          [{ kind: "text", text: "First" }],
          [{ kind: "text", text: "Second" }],
        ]);
        expect(delivered).toEqual([{ parts: [{ kind: "text", text: "Second" }], mode: "steer" }]);
      } finally {
        view.unmount();
      }
    });

    test("sends the parts that the chat decorates", async () => {
      const { view, sendAgentMessage, delivered } = renderChatSend({
        decorateParts: (parts) => [...parts, { kind: "text", text: "<open workflow>" }],
      });
      try {
        await act(async () => {
          expect(await view.result.current.onSend(textDraft("Add QA"), "default")).toBe(true);
        });

        // The transcript shows only the text of the user.
        expect(sendAgentMessage.mock.calls[0]?.[1]).toEqual([{ kind: "text", text: "Add QA" }]);
        expect(delivered[0]?.parts).toEqual([
          { kind: "text", text: "Add QA" },
          { kind: "text", text: "<open workflow>" },
        ]);
      } finally {
        view.unmount();
      }
    });

    test("follows a live model switch for an audio steer without a new user message", async () => {
      const audio = {
        ...PDF_MODEL,
        id: "openai/audio",
        modelId: "audio",
        attachmentSupport: { ...NO_FILES, audio: true },
      };
      const props = {
        identity: SESSION,
        isSessionWorking: true,
        modelCatalog: { ...MODEL_CATALOG, models: [PDF_MODEL, audio] },
        messages: [userMessageWithModel(PDF_MODEL.modelId)],
        selectedModelDescriptor: audio,
        target: { canSend: true, resolve: existingSession },
      };
      const draft = textDraft("Listen");
      draft.attachments = [
        createComposerAttachment(
          {
            name: "clip.wav",
            kind: "audio",
            mime: "audio/wav",
            file: new File(["audio"], "clip.wav", { type: "audio/wav" }),
          },
          "voice",
        ),
      ];
      const { view, delivered } = renderChatSend(props, {
        stageAttachment: async () => "/staged/clip.wav",
      });
      try {
        await act(async () => {
          expect(await view.result.current.onSend(draft, "steer")).toBe(false);
        });
        view.rerender({
          ...props,
          runningTurnSelection: { providerId: audio.providerId, modelId: audio.modelId },
        });
        await act(async () => {
          expect(await view.result.current.onSend(draft, "steer")).toBe(true);
        });
        expect(delivered).toHaveLength(1);
      } finally {
        view.unmount();
      }
    });

    test("checks a steer against the model of the running turn", async () => {
      const textOnly = {
        ...PDF_MODEL,
        id: "openai/gpt-text",
        modelId: "gpt-text",
        attachmentSupport: NO_FILES,
      };
      const catalog = { ...MODEL_CATALOG, models: [PDF_MODEL, textOnly] };
      // The composer selects a text-only model while the running turn reads PDF files.
      const pdfTurn = renderChatSend(
        {
          isSessionWorking: true,
          modelCatalog: catalog,
          messages: [userMessageWithModel("gpt-5")],
          selectedModelDescriptor: textOnly,
        },
        { stageAttachment: stageBriefOnHost },
      );
      const textTurn = renderChatSend(
        {
          isSessionWorking: true,
          modelCatalog: catalog,
          messages: [userMessageWithModel("gpt-text")],
          selectedModelDescriptor: PDF_MODEL,
        },
        { stageAttachment: stageBriefOnHost },
      );
      try {
        await act(async () => {
          expect(await pdfTurn.view.result.current.onSend(attachmentDraft(), "default")).toBe(
            false,
          );
          expect(await pdfTurn.view.result.current.onSend(attachmentDraft(), "steer")).toBe(true);
          expect(await textTurn.view.result.current.onSend(attachmentDraft(), "steer")).toBe(false);
        });

        expect(pdfTurn.delivered).toEqual([
          {
            parts: [
              { kind: "text", text: "please review" },
              {
                kind: "attachment",
                attachment: expect.objectContaining({ path: "/staged/brief.pdf" }),
              },
            ],
            mode: "steer",
          },
        ]);
        expect(textTurn.delivered).toEqual([]);
      } finally {
        pdfTurn.view.unmount();
        textTurn.view.unmount();
      }
    });

    test("keeps a goal command that the session runtime cannot run", async () => {
      const { view, delivered } = renderChatSend({}, { runtimeVersion: "2.0.24" });
      const goalDraft = {
        segments: [
          createSlashCommandSegment({ ...GOAL_SLASH_COMMAND, hints: [] }),
          createTextSegment(" pause"),
        ],
        attachments: [],
      };
      try {
        await act(async () => {
          await expect(view.result.current.onSend(goalDraft, "default")).rejects.toThrow(
            "Goals need OpenCode 2.2.1 or later.",
          );
        });
        expect(delivered).toEqual([]);
      } finally {
        view.unmount();
      }
    });

    test.each([
      { profile: undefined, runtimeVersion: "2.2.1", isCommand: true },
      { profile: undefined, runtimeVersion: "2.0.24", isCommand: false },
      { profile: "work", runtimeVersion: "2.0.24", workProfileVersion: "2.2.1", isCommand: true },
      { profile: "work", runtimeVersion: "2.2.1", workProfileVersion: "2.0.24", isCommand: false },
      { profile: "work", runtimeVersion: "2.2.1", workProfileVersion: null, isCommand: false },
      { profile: "work", runtimeVersion: "2.2.1", isCommand: false },
    ])("reads goals from the profile of the session: %o", ({ profile, isCommand, ...versions }) => {
      const { view } = renderChatSend({ runtimeProfileId: profile }, versions);
      expect(view.result.current.typedGoalIsCommand).toBe(isCommand);
      view.unmount();
    });

    test("shows the first message of a chat until its new session has it", async () => {
      const started = Promise.withResolvers<AgentChatResolvedTarget>();
      const target = { canSend: true, resolve: () => started.promise };
      const models = { modelCatalog: MODEL_CATALOG, selectedModelDescriptor: PDF_MODEL };
      const { view } = renderChatSend({ identity: null, target });
      const draft = textDraft("Start here");
      try {
        let result!: Promise<AgentChatSendResult>;
        act(() => {
          result = view.result.current.onSend(draft, "default");
        });
        expect(view.result.current.pendingFirstMessage).toBe(draft);

        await act(async () => {
          started.resolve({ result: true, startedSession: SESSION });
          expect(await result).toBe(true);
        });
        expect(view.result.current.pendingFirstMessage).toBe(draft);
        view.rerender({ ...models, identity: SESSION, target });
        expect(view.result.current.pendingFirstMessage).toBe(draft);
        view.rerender({
          ...models,
          identity: { ...SESSION, externalSessionId: "session-2" },
          target,
        });
        expect(view.result.current.pendingFirstMessage).toBeNull();
        // The task loses its sessions, as after a reset.
        view.rerender({ ...models, identity: null, target });
        expect(view.result.current.pendingFirstMessage).toBeNull();
      } finally {
        view.unmount();
      }
    });

    test("a start that fails takes the first message back", async () => {
      const { view } = renderChatSend({
        identity: null,
        target: {
          canSend: true,
          resolve: async () => {
            throw new Error("The worktree could not start.");
          },
        },
      });
      try {
        await act(async () => {
          await expect(view.result.current.onSend(textDraft("Start"), "default")).rejects.toThrow(
            "The worktree could not start.",
          );
        });
        expect(view.result.current.pendingFirstMessage).toBeNull();
      } finally {
        view.unmount();
      }
    });

    test("ends the send and reports a failure", async () => {
      const failure = new Error("send failed");
      const onFailure = mock((_cause: Error) => {});
      const { view, sendAgentMessage } = renderChatSend({
        target: { canSend: true, resolve: existingSession, onFailure },
      });
      sendAgentMessage.mockImplementationOnce(async () => {
        throw failure;
      });
      try {
        await act(async () => {
          expect(await view.result.current.onSend(textDraft("Hello"), "default")).toBe(false);
        });

        expect(onFailure.mock.calls).toEqual([[failure]]);
      } finally {
        view.unmount();
      }
    });

    test("ends the send when attachment staging fails", async () => {
      const { view, delivered } = renderChatSend(
        {},
        {
          stageAttachment: async () => {
            throw new Error("staging failed");
          },
        },
      );
      try {
        await act(async () => {
          await expect(view.result.current.onSend(attachmentDraft(), "default")).rejects.toThrow(
            "staging failed",
          );
        });

        expect(delivered).toEqual([]);
      } finally {
        view.unmount();
      }
    });
  });
});
