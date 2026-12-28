import "../../test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import type { AgentModelCatalog } from "@openducktor/core";
import {
  type AgentChatComposerDraft,
  createComposerAttachment,
  createSlashCommandSegment,
  createTextSegment,
} from "../../drafts/agent-chat-composer-draft";
import { testWorkspaceCheckout } from "../../test-support/runner-fixture";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { type ComposerPolicyModel, useComposerPolicy } from "./agent-chat-composer-policy";

const model = (overrides: Partial<ComposerPolicyModel> = {}): ComposerPolicyModel => ({
  selectedModelDescriptor: null,
  runningTurnModel: null,
  isSessionWorking: false,
  isSending: false,
  isStarting: false,
  isInteractionEnabled: true,
  isReadOnly: false,
  isWaitingInput: false,
  isResumingSession: false,
  speed: null,
  supportsAttachments: true,
  steerBlockedReason: null,
  typedGoalIsCommand: false,
  supportsFileSearch: true,
  supportsSubagentReferences: true,
  supportsSlashCommands: true,
  supportsSkillReferences: true,
  pullRequestSource: null,
  sessionMentionScope: null,
  readOnlyReason: null,
  messageQueue: null,
  ...overrides,
});

const textDraft = (text: string): AgentChatComposerDraft => ({
  segments: [createTextSegment(text, "text-1")],
  attachments: [],
});

const resolve = async (
  input: Partial<Parameters<typeof useComposerPolicy>[0]> & { model: ComposerPolicyModel },
) => {
  const harness = createHookHarness(useComposerPolicy, {
    draft: textDraft("Hello"),
    primaryMode: "default",
    settingsReady: true,
    steerShortcutLabel: "⌘ Enter",
    ...input,
  });
  await harness.mount();
  const policy = harness.getLatest();
  await harness.unmount();
  return policy;
};

describe("useComposerPolicy", () => {
  test("applies the rules of a picked command to a typed /goal that runs as the command", async () => {
    const pendingSendItems = [
      {
        key: "browser_annotations" as const,
        count: 1,
        accessibleLabel: "1 pending browser annotation",
        attachments: {
          items: [{ kind: "image" as const, name: "annotation-1.png", mime: "image/png" }],
          removalHint: "Turn off Screenshot.",
        },
      },
    ];
    const goal = (typedGoalIsCommand: boolean, overrides: Partial<ComposerPolicyModel> = {}) =>
      resolve({
        model: model({
          pendingSendItems,
          supportsAttachments: false,
          typedGoalIsCommand,
          ...overrides,
        }),
        draft: textDraft("/goal finish the tests"),
        primaryMode: "steer",
      });

    const command = await goal(true);
    expect(command.pendingSendBlockedReason).toBeNull();
    expect(command.sendDisabled).toBe(false);
    expect((await goal(true, { isSessionWorking: true })).deliveryModes.steer).toEqual({
      disabled: true,
      blockedReason: "A slash command cannot join running work.",
    });

    const text = await goal(false);
    expect(text.pendingSendBlockedReason).toContain("Turn off Screenshot.");
    expect(text.sendDisabled).toBe(true);
  });

  test("names the reference triggers and the queue keys while a turn runs", async () => {
    const policy = await resolve({ model: model({ isSessionWorking: true }) });

    expect(policy.placeholder).toBe(
      "@ for files and subagents; / for commands; $ for skills; Enter to queue; ⌘ Enter to steer",
    );
    expect(policy.sendDisabled).toBe(false);
  });

  test("leaves the key hints out when the client has no steer shortcut", async () => {
    const policy = await resolve({
      model: model({ isSessionWorking: true }),
      steerShortcutLabel: null,
    });

    expect(policy.placeholder).toBe("@ for files and subagents; / for commands; $ for skills");
    expect(policy.placeholderHints).toEqual([
      "@ for files and subagents",
      "/ for commands",
      "$ for skills",
    ]);
  });

  test("names only subagents in the reference hint of a composer without file search", async () => {
    const policy = await resolve({ model: model({ supportsFileSearch: false }) });

    expect(policy.placeholder).toBe("@ for subagents; / for commands; $ for skills");
  });

  test("names the pull request trigger for a composer with a workspace", async () => {
    const policy = await resolve({
      model: model({
        pullRequestSource: { workspace: { workspaceId: "workspace-1" } },
      }),
      steerShortcutLabel: null,
    });

    expect(policy.placeholder).toBe(
      "@ for files and subagents; / for commands; $ for skills; # for PRs",
    );
  });

  test("names models in the reference hint only on a host with model mentions", async () => {
    const modelCheckout = testWorkspaceCheckout();
    const policy = await resolve({
      model: model({
        sessionMentionScope: {
          modelCheckout,
          directory: {
            workspaceId: modelCheckout.workspaceId,
            currentSessionId: null,
            context: null,
          },
        },
      }),
    });
    expect(policy.placeholderHints?.[0]).toBe("@ for files, subagents, sessions and models");
    const modelsOnly = await resolve({
      model: model({ sessionMentionScope: { modelCheckout, directory: null } }),
    });
    expect(modelsOnly.placeholderHints?.[0]).toBe("@ for files, subagents and models");
  });

  test("lists no hint when the runtime offers no trigger", async () => {
    const policy = await resolve({
      model: model({
        supportsFileSearch: false,
        supportsSubagentReferences: false,
        supportsSlashCommands: false,
        supportsSkillReferences: false,
      }),
      steerShortcutLabel: null,
    });

    expect(policy.placeholder).toBe("Type a message");
    expect(policy.placeholderHints).toEqual([]);
  });

  test("asks for the pending request while the session waits for input", async () => {
    const policy = await resolve({ model: model({ isWaitingInput: true }) });

    expect(policy.placeholder).toBe("Resolve the pending request above to continue");
    expect(policy.placeholderHints).toBeNull();
    expect(policy.isComposerInputDisabled).toBe(true);
    expect(policy.sendDisabled).toBe(true);
  });

  test("blocks a send that has no content and no pending review comments", async () => {
    expect((await resolve({ model: model(), draft: textDraft("  ") })).sendDisabled).toBe(true);
    expect(
      (
        await resolve({
          model: model({
            pendingSendItems: [
              { key: "review_comments", count: 1, accessibleLabel: "1 pending review comment" },
            ],
          }),
          draft: textDraft(""),
        })
      ).sendDisabled,
    ).toBe(false);
  });

  test("blocks a slash command with attachments", async () => {
    const draft: AgentChatComposerDraft = {
      segments: [
        createSlashCommandSegment({
          id: "review",
          trigger: "review",
          title: "review",
          source: "command",
          hints: [],
        }),
      ],
      attachments: [createComposerAttachment({ name: "a.png", kind: "image", path: "/tmp/a.png" })],
    };

    const policy = await resolve({ model: model(), draft });

    expect(policy.hasSlashAttachmentConflict).toBe(true);
    expect(policy.sendDisabled).toBe(true);
  });

  test("lets a draft keep attachments before model selection and validates them before send", async () => {
    const pdf = createComposerAttachment({
      name: "brief.pdf",
      kind: "pdf",
      path: "/tmp/brief.pdf",
    });
    const draft = { ...textDraft("Read the brief"), attachments: [pdf] };
    const pending = await resolve({ model: model({ canSend: false }), draft });
    expect(pending.attachmentErrors).toEqual({});
    expect(pending.sendDisabled).toBe(true);
    const unknown = await resolve({ model: model({ canSend: true }), draft });
    expect(unknown.attachmentErrors[pdf.id]).toContain("attachment capability");
    expect(unknown.sendDisabled).toBe(true);
  });

  test("uses the handoff model for attachments until the user cancels the handoff", async () => {
    const codex: AgentModelCatalog["models"][number] = {
      id: "codex-model",
      modelId: "codex-model",
      modelName: "Codex model",
      providerId: "openai",
      providerName: "OpenAI",
      variants: [],
      attachmentSupport: { image: true, audio: false, video: false, pdf: false },
    };
    const claude = {
      ...codex,
      id: "claude-model",
      modelId: "claude-model",
      modelName: "Claude model",
      providerId: "claude",
      providerName: "Claude",
      attachmentSupport: { ...codex.attachmentSupport!, pdf: true },
    };
    const pdf = createComposerAttachment({
      name: "brief.pdf",
      kind: "pdf",
      path: "/tmp/brief.pdf",
    });
    const draft = { ...textDraft("Read the brief"), attachments: [pdf] };
    const toClaude = await resolve({
      model: model({ selectedModelDescriptor: codex }),
      draft,
      handoffSelection: { descriptor: claude, supportsAttachments: true },
    });
    expect(toClaude.sendDisabled).toBe(false);
    expect(toClaude.defaultSendDisabled).toBe(false);
    expect(toClaude.attachmentSupport?.pdf).toBe(true);

    for (const policy of [
      await resolve({ model: model({ selectedModelDescriptor: codex }), draft }),
      await resolve({
        model: model({ selectedModelDescriptor: claude }),
        draft,
        handoffSelection: { descriptor: codex, supportsAttachments: true },
      }),
    ]) {
      expect(policy.attachmentErrors[pdf.id]).toContain("does not support pdf attachments");
      expect(policy.sendDisabled).toBe(true);
    }
  });

  test("keeps send closed until the chat settings load", async () => {
    const policy = await resolve({ model: model(), settingsReady: false });

    expect(policy.sendDisabled).toBe(true);
    expect(policy.sendBlockedReason).toBe(
      "Load session settings before sending. Use Retry settings if the read failed.",
    );
  });

  test("closes send when the chat cannot send now", async () => {
    expect((await resolve({ model: model({ canSend: false }) })).sendDisabled).toBe(true);
  });

  test("blocks send when a non-standard speed is blocked by account availability", async () => {
    const blocked = await resolve({
      model: model({
        speed: {
          key: "session-1",
          choice: "fast",
          levels: [{ id: "fast", label: "Fast" }],
          blockedReason: "Fast mode requires an active plan.",
          pending: false,
          disabled: false,
          error: null,
          onChange: () => {},
        },
      }),
    });
    expect(blocked.sendDisabled).toBe(true);
    expect(blocked.sendBlockedReason).toBe("Fast mode requires an active plan.");

    const standard = await resolve({
      model: model({
        speed: {
          key: "session-1",
          choice: "standard",
          levels: [{ id: "fast", label: "Fast" }],
          blockedReason: "Fast mode requires an active plan.",
          pending: false,
          disabled: false,
          error: null,
          onChange: () => {},
        },
      }),
    });
    expect(standard.sendDisabled).toBe(false);
    expect(standard.sendBlockedReason).toBeNull();
  });

  test("keeps active-turn steering enabled when next-turn speed is blocked", async () => {
    const blockedSpeed = {
      key: "session-1",
      choice: "fast",
      levels: [{ id: "fast", label: "Fast" }],
      blockedReason: "Fast mode requires an active plan.",
      pending: false,
      disabled: false,
      error: null,
      onChange: () => {},
    };

    const steerPrimary = await resolve({
      primaryMode: "steer",
      model: model({
        isSessionWorking: true,
        foregroundTurnActive: true,
        speed: blockedSpeed,
      }),
    });
    expect(steerPrimary.sendInputBlocked).toBe(false);
    expect(steerPrimary.sendDisabled).toBe(false);
    expect(steerPrimary.sendBlockedReason).toBeNull();
    expect(steerPrimary.defaultSendDisabled).toBe(true);

    const queuePrimary = await resolve({
      primaryMode: "default",
      model: model({
        isSessionWorking: true,
        foregroundTurnActive: true,
        speed: blockedSpeed,
      }),
    });
    expect(queuePrimary.sendInputBlocked).toBe(false);
    expect(queuePrimary.defaultSendDisabled).toBe(true);
    expect(queuePrimary.sendDisabled).toBe(true);
    expect(queuePrimary.sendBlockedReason).toBe("Fast mode requires an active plan.");

    const idleSteer = await resolve({
      primaryMode: "steer",
      model: model({
        isSessionWorking: false,
        foregroundTurnActive: false,
        speed: blockedSpeed,
      }),
    });
    expect(idleSteer.sendDisabled).toBe(true);
    expect(idleSteer.sendBlockedReason).toBe("Fast mode requires an active plan.");
  });

  test("offers audio for a steer without allowing it on the next turn", async () => {
    const next = {
      id: "next",
      providerId: "test",
      providerName: "Test",
      modelId: "next",
      modelName: "Next",
      variants: [],
      attachmentSupport: { image: true, audio: false, video: false, pdf: false },
    };
    const running = {
      ...next,
      id: "running",
      modelId: "running",
      attachmentSupport: { ...next.attachmentSupport, audio: true },
    };
    const session = model({
      isSessionWorking: true,
      selectedModelDescriptor: next,
      runningTurnModel: running,
    });
    const draft = {
      segments: [],
      attachments: [
        createComposerAttachment({ name: "voice.wav", kind: "audio", path: "/tmp/voice.wav" }),
      ],
    };
    for (const primaryMode of ["steer", "default"] as const) {
      const policy = await resolve({ model: session, draft, primaryMode });
      expect(policy.steerAttachmentSupport?.audio).toBe(true);
      expect(policy.attachmentSupport?.audio).toBe(false);
      expect(policy.deliveryModes.steer.disabled).toBe(false);
      expect(policy.deliveryModes.default.disabled).toBe(true);
    }
    for (const input of [
      { model: { ...session, foregroundTurnActive: false } },
      { model: { ...session, steerBlockedReason: "Cannot steer" } },
      { model: session, handoffSelection: { descriptor: next, supportsAttachments: true } },
    ]) {
      expect((await resolve(input)).steerAttachmentSupport).toBeUndefined();
    }
  });

  test("reports per-mode delivery readiness and blocked reasons for queue and steer", async () => {
    const blockedSteer = await resolve({
      primaryMode: "steer",
      model: model({
        isSessionWorking: true,
        foregroundTurnActive: true,
        steerBlockedReason: "OpenCode 1.0.0 cannot steer running work.",
      }),
    });
    expect(blockedSteer.deliveryModes.steer).toEqual({
      disabled: true,
      blockedReason: "OpenCode 1.0.0 cannot steer running work.",
    });
    expect(blockedSteer.deliveryModes.default).toEqual({
      disabled: false,
      blockedReason: null,
    });

    const codex = {
      id: "openai/gpt-5",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "gpt-5",
      modelName: "GPT-5",
      variants: [],
      attachmentSupport: { image: true, audio: false, video: false, pdf: false },
    };
    const claude = {
      id: "anthropic/claude-sonnet-4",
      providerId: "anthropic",
      providerName: "Anthropic",
      modelId: "claude-sonnet-4",
      modelName: "Claude Sonnet 4",
      variants: [],
      attachmentSupport: { image: true, audio: false, video: false, pdf: true },
    };
    const pdf = {
      id: "att-pdf",
      name: "spec.pdf",
      kind: "pdf" as const,
      mime: "application/pdf",
      path: "/tmp/spec.pdf",
    };
    const queueBlocked = await resolve({
      primaryMode: "default",
      draft: { segments: [], attachments: [pdf] },
      model: model({
        isSessionWorking: true,
        foregroundTurnActive: true,
        selectedModelDescriptor: codex,
        runningTurnModel: claude,
      }),
    });
    expect(queueBlocked.deliveryModes.default.disabled).toBe(true);
    expect(queueBlocked.deliveryModes.default.blockedReason).toContain(
      "does not support pdf attachments",
    );
    expect(queueBlocked.deliveryModes.steer).toEqual({
      disabled: false,
      blockedReason: null,
    });

    const betweenGoalTurns = await resolve({
      primaryMode: "default",
      model: model({
        isSessionWorking: true,
        foregroundTurnActive: false,
        steerBlockedReason: "Not applicable without foreground turn",
        goalRow: { status: "active" },
      }),
    });
    expect(betweenGoalTurns.deliveryModes.steer).toEqual({
      disabled: false,
      blockedReason: null,
    });
  });
});

describe("useComposerPolicy prediction", () => {
  const emptyDraft = (): AgentChatComposerDraft => ({
    segments: [createTextSegment("", "text-1")],
    attachments: [],
  });
  const prediction = () => {
    const dismissed: string[] = [];
    return {
      dismissed,
      model: {
        text: "Run the tests",
        suppress: () => void dismissed.push("turn-1"),
      },
    };
  };

  test("offers the prediction of an idle session with an empty draft", async () => {
    const { model: composerPrediction, dismissed } = prediction();
    const policy = await resolve({ model: model({ composerPrediction }), draft: emptyDraft() });

    expect(policy.prediction?.text).toBe("Run the tests");
    policy.prediction?.suppress();
    expect(dismissed).toEqual(["turn-1"]);
  });

  test("offers the prediction while the session settles, with Send closed", async () => {
    const policy = await resolve({
      model: model({
        composerPrediction: prediction().model,
        canSend: false,
        isSettling: true,
      }),
      draft: emptyDraft(),
    });

    expect(policy.prediction?.text).toBe("Run the tests");
    expect(policy.sendDisabled).toBe(true);
  });

  test.each<
    [string, Partial<Parameters<typeof useComposerPolicy>[0]> & { model: ComposerPolicyModel }]
  >([
    [
      "a draft with a space",
      { model: model({ composerPrediction: prediction().model }), draft: textDraft(" ") },
    ],
    [
      "a draft with a file",
      {
        model: model({ composerPrediction: prediction().model }),
        draft: {
          segments: [createTextSegment("", "text-1")],
          attachments: [
            createComposerAttachment(
              { name: "a.png", kind: "image", path: "/tmp/a.png" },
              "file-1",
            ),
          ],
        },
      },
    ],
    [
      "pending review comments",
      {
        model: model({
          composerPrediction: prediction().model,
          pendingSendItems: [
            { key: "review_comments", count: 1, accessibleLabel: "1 pending review comment" },
          ],
        }),
      },
    ],
    [
      "a running session",
      { model: model({ composerPrediction: prediction().model, isSessionWorking: true }) },
    ],
    [
      "a session that cannot take a message",
      { model: model({ composerPrediction: prediction().model, canSend: false }) },
    ],
    [
      "a pending question",
      { model: model({ composerPrediction: prediction().model, isWaitingInput: true }) },
    ],
    [
      "a read-only session",
      { model: model({ composerPrediction: prediction().model, isReadOnly: true }) },
    ],
    [
      "a send that starts",
      { model: model({ composerPrediction: prediction().model, isStarting: true }) },
    ],
    [
      "settings that did not load",
      { model: model({ composerPrediction: prediction().model }), settingsReady: false },
    ],
    [
      "a pending handoff",
      {
        model: model({ composerPrediction: prediction().model }),
        handoffSelection: {
          descriptor: {
            id: "claude-model",
            modelId: "claude-model",
            modelName: "Claude model",
            providerId: "claude",
            providerName: "Claude",
            variants: [],
          },
          supportsAttachments: true,
        },
      },
    ],
    [
      "a queued message",
      {
        model: model({
          composerPrediction: prediction().model,
          messageQueue: {
            queue: {
              target: {
                runnerId: "runner-1",
                workspaceId: "workspace-1",
                runtimeKind: "codex",
                workingDirectory: "/repo",
                externalSessionId: "session-1",
                sessionScope: { kind: "repository", workspaceId: "workspace-1" },
              },
              revision: 1,
              entries: [
                {
                  submissionId: "submission-1",
                  parts: [{ kind: "text", text: "Next" }],
                  queuedAt: "2026-12-20T10:00:00.000Z",
                  state: "queued",
                },
              ],
              pause: null,
            },
            onAction: async () => {},
            onSaveEdit: async () => {},
          },
        }),
      },
    ],
  ])("offers no prediction with %s", async (_label, input) => {
    const policy = await resolve({ draft: emptyDraft(), ...input });

    expect(policy.prediction).toBeNull();
  });
});
