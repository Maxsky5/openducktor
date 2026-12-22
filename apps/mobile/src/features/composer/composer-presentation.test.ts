import { describe, expect, test } from "bun:test";
import { testWorkspaceCheckout } from "@openducktor/frontend-core/test-support/runner-fixture";
import {
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import {
  composerBoundingHeight,
  composerCardState,
  composerFieldText,
  composerModelText,
  pendingSendWarnings,
  sendButtonState,
  sendDeliveryMenu,
} from "./composer-presentation";

test("bounds the composer only by a low column", () => {
  expect(composerBoundingHeight(320)).toBe(320);
  expect(composerBoundingHeight(700)).toBe(composerBoundingHeight(640));
});

describe("composerFieldText", () => {
  const noTriggers = {
    supportsFileSearch: false,
    supportsSubagentReferences: false,
    supportsSlashCommands: false,
    supportsSkillReferences: false,
    pullRequestSource: null,
    sessionMentionScope: null,
  };

  test("keeps the full reference hint for screen readers and names models on supported hosts", () => {
    const modelCheckout = testWorkspaceCheckout();
    const references = "@ for files, subagents, sessions and models";
    const text = composerFieldText(
      {
        placeholder: references,
        placeholderHints: [references, "/ for commands", "$ for skills", "# for PRs"],
      },
      {
        supportsFileSearch: true,
        supportsSubagentReferences: true,
        supportsSlashCommands: true,
        supportsSkillReferences: true,
        pullRequestSource: { workspace: { workspaceId: modelCheckout.workspaceId } },
        sessionMentionScope: {
          modelCheckout,
          directory: {
            workspaceId: modelCheckout.workspaceId,
            currentSessionId: null,
            context: null,
          },
        },
      },
    );
    expect(text).toEqual({
      placeholder: "@ files, models · / commands · $ skills · # PRs",
      hint: "Type @ for files, subagents, sessions and models, / for commands, $ for skills, # for PRs.",
    });
  });

  test("names models when the host only offers model mentions", () => {
    const hint = "@ for models";
    expect(
      composerFieldText(
        { placeholder: hint, placeholderHints: [hint] },
        {
          ...noTriggers,
          sessionMentionScope: { modelCheckout: testWorkspaceCheckout(), directory: null },
        },
      ),
    ).toEqual({ placeholder: "@ models", hint: "Type @ for models." });
  });

  test("shortens the visible hint at large text sizes while retaining every spoken hint", () => {
    const text = composerFieldText(
      {
        placeholder: "@ for models; $ for skills",
        placeholderHints: ["@ for models", "$ for skills"],
      },
      {
        ...noTriggers,
        supportsSkillReferences: true,
        sessionMentionScope: { modelCheckout: testWorkspaceCheckout(), directory: null },
      },
      true,
    );
    expect(text).toEqual({ placeholder: "@ models", hint: "Type @ for models, $ for skills." });
  });

  test("keeps the compact trigger labels on hosts without model mentions", () => {
    const hints = ["@ for files and subagents", "/ for commands", "$ for skills"];
    expect(
      composerFieldText(
        { placeholder: hints.join("; "), placeholderHints: hints },
        {
          ...noTriggers,
          supportsFileSearch: true,
          supportsSubagentReferences: true,
          supportsSlashCommands: true,
          supportsSkillReferences: true,
        },
      ),
    ).toEqual({
      placeholder: "@ files · / commands · $ skills",
      hint: "Type @ for files and subagents, / for commands, $ for skills.",
    });
    expect(
      composerFieldText(
        { placeholder: "@ for subagents", placeholderHints: ["@ for subagents"] },
        {
          ...noTriggers,
          supportsSubagentReferences: true,
        },
      ),
    ).toEqual({ placeholder: "@ subagents", hint: "Type @ for subagents." });
  });

  test("gives no hint when the runtime offers no trigger", () => {
    expect(
      composerFieldText({ placeholder: "Type a message", placeholderHints: [] }, noTriggers),
    ).toEqual({
      placeholder: "Type a message",
      hint: null,
    });
  });

  test("keeps a state message of the policy as the placeholder", () => {
    const text = "Resolve the pending request above to continue";
    expect(
      composerFieldText(
        { placeholder: text, placeholderHints: null },
        { ...noTriggers, supportsFileSearch: true },
      ),
    ).toEqual({ placeholder: text, hint: text });
  });
});

describe("sendButtonState", () => {
  test("closes the button while there is nothing to send", () => {
    expect(sendButtonState({ hasContent: false, sendDisabled: true, busy: false })).toBe("blocked");
    expect(sendButtonState({ hasContent: false, sendDisabled: false, busy: false })).toBe(
      "blocked",
    );
  });

  test("shows a closed send as gray and an open send as ready", () => {
    expect(sendButtonState({ hasContent: true, sendDisabled: true, busy: false })).toBe("blocked");
    expect(sendButtonState({ hasContent: true, sendDisabled: false, busy: false })).toBe("ready");
  });

  test("shows progress while a send prepares, also after the draft clears", () => {
    expect(sendButtonState({ hasContent: false, sendDisabled: true, busy: true })).toBe("busy");
  });
});

describe("sendDeliveryMenu", () => {
  const openModes = {
    default: { disabled: false, blockedReason: null },
    steer: { disabled: false, blockedReason: null },
  };
  const working = {
    turnActive: true,
    handoffSelected: false,
    primaryMode: "default" as const,
    gateOpen: true,
    deliveryModes: openModes,
  };

  test("disables opening the menu while idle or during a runtime handoff while keeping items populated", () => {
    for (const overrides of [{ turnActive: false }, { handoffSelected: true }]) {
      const menu = sendDeliveryMenu({ ...working, ...overrides, baseHint: "Waiting" });
      expect(menu.enabled).toBe(false);
      expect(menu.openOnTap).toBe(false);
      expect(menu.alternateAction).toBeNull();
      expect(menu.hint).toBe("Waiting");
      expect(menu.items.map((item) => item.id)).toEqual(["default", "steer"]);
    }
  });

  test("lists the primary mode first and keeps tap on primary when both modes are open", () => {
    const queueFirst = sendDeliveryMenu(working);
    expect(queueFirst.enabled).toBe(true);
    expect(queueFirst.items.map((item) => item.id)).toEqual(["default", "steer"]);
    expect(queueFirst.openOnTap).toBe(false);
    expect(queueFirst.alternateAction?.id).toBe("steer");
    expect(queueFirst.hint).toBe("Hold for send options.");

    const steerFirst = sendDeliveryMenu({ ...working, primaryMode: "steer" });
    expect(steerFirst.enabled).toBe(true);
    expect(steerFirst.items.map((item) => item.id)).toEqual(["steer", "default"]);
    expect(steerFirst.openOnTap).toBe(false);
    expect(steerFirst.alternateAction?.id).toBe("default");
    expect(steerFirst.hint).toBe("Hold for send options.");
  });

  test("opens the menu on tap so the user can queue when steer is default and blocked", () => {
    const menu = sendDeliveryMenu({
      ...working,
      primaryMode: "steer",
      deliveryModes: {
        default: { disabled: false, blockedReason: null },
        steer: { disabled: true, blockedReason: "OpenCode 1.0.0 cannot steer running work." },
      },
      baseHint: "OpenCode 1.0.0 cannot steer running work.",
    });
    expect(menu.openOnTap).toBe(true);
    expect(menu.items[0]).toMatchObject({
      id: "steer",
      disabled: true,
      detail: "OpenCode 1.0.0 cannot steer running work.",
    });
    expect(menu.items[1]).toMatchObject({ id: "default", disabled: false });
    expect(menu.alternateAction?.id).toBe("default");
    expect(menu.hint).toBe("OpenCode 1.0.0 cannot steer running work. Tap for send options.");
  });

  test("opens the menu on tap and explains why queue is blocked", () => {
    const menu = sendDeliveryMenu({
      ...working,
      primaryMode: "default",
      deliveryModes: {
        default: {
          disabled: true,
          blockedReason: "The selected model does not accept PDF attachments.",
        },
        steer: { disabled: false, blockedReason: null },
      },
    });
    expect(menu.openOnTap).toBe(true);
    expect(menu.items[0]).toMatchObject({
      id: "default",
      disabled: true,
      detail: "The selected model does not accept PDF attachments.",
    });
    expect(menu.items[1]).toMatchObject({ id: "steer", disabled: false });
    expect(menu.alternateAction?.id).toBe("steer");
    expect(menu.hint).toBe("Tap for send options.");
  });

  test("disables both choices and omits the hold hint when both modes or the host gate are blocked", () => {
    for (const overrides of [
      {
        deliveryModes: {
          default: { disabled: true, blockedReason: null },
          steer: { disabled: true, blockedReason: null },
        },
      },
      { gateOpen: false },
    ]) {
      const menu = sendDeliveryMenu({ ...working, ...overrides });
      expect(menu.items.every((item) => item.disabled)).toBe(true);
      expect(menu.openOnTap).toBe(false);
      expect(menu.alternateAction).toBeNull();
      expect(menu.hint).toBeNull();
    }
    const disconnected = sendDeliveryMenu({
      ...working,
      gateOpen: false,
      baseHint: "Available when the host connection is live.",
    });
    expect(disconnected.hint).toBe("Available when the host connection is live.");
  });
});

describe("composerCardState", () => {
  test("shows the waiting look while the session waits for input", () => {
    expect(
      composerCardState({ isWaitingInput: true, inputDisabled: true, isSubmitting: false }),
    ).toBe("waiting");
  });

  test("fades the card while the field is off, but not while a send locks it", () => {
    expect(
      composerCardState({ isWaitingInput: false, inputDisabled: true, isSubmitting: false }),
    ).toBe("muted");
    expect(
      composerCardState({ isWaitingInput: false, inputDisabled: true, isSubmitting: true }),
    ).toBe("active");
    expect(
      composerCardState({ isWaitingInput: false, inputDisabled: false, isSubmitting: false }),
    ).toBe("active");
  });
});

describe("composerModelText", () => {
  const catalog: AgentModelCatalog = {
    runtime: CLAUDE_RUNTIME_DESCRIPTOR,
    models: [
      {
        id: "anthropic/opus",
        providerId: "anthropic",
        providerName: "Anthropic",
        modelId: "opus-4",
        modelName: "Opus 4",
        variants: ["high"],
      },
    ],
    defaultModelsByProvider: {},
  };

  test("names the control Model while the session has no model", () => {
    expect(composerModelText({ selectedModel: null, modelName: undefined, catalog })).toEqual({
      label: "Model",
      profile: null,
      effort: null,
      speedTone: "standard",
      accessibilityLabel: "Select model",
    });
  });

  test("shows the catalog name and the effort level of the selected model", () => {
    const text = composerModelText({
      selectedModel: {
        runtimeKind: "claude",
        providerId: "anthropic",
        modelId: "opus-4",
        variant: "high",
      },
      modelName: "Opus 4",
      catalog,
    });
    expect(text.label).toBe("Opus 4");
    expect(text.profile).toBeNull();
    expect(text.effort).toBe("high");
    expect(text.speedTone).toBe("standard");
    expect(text.accessibilityLabel).toContain("Claude");
    expect(text.accessibilityLabel).toContain("Opus 4");
    expect(text.accessibilityLabel).toContain("Effort high");
  });

  test("shows OpenCode profile label and falls back to profile ID when unlisted", () => {
    const opencodeCatalog: AgentModelCatalog = {
      runtime: OPENCODE_RUNTIME_DESCRIPTOR,
      models: [
        {
          id: "openai/gpt-5",
          providerId: "openai",
          providerName: "OpenAI",
          modelId: "gpt-5",
          modelName: "GPT-5",
          variants: ["high"],
        },
      ],
      profiles: [{ id: "build", name: "build", label: "Builder", mode: "primary" }],
      defaultModelsByProvider: {},
    };
    const listed = composerModelText({
      selectedModel: {
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        profileId: "build",
        variant: "high",
      },
      modelName: "GPT-5",
      catalog: opencodeCatalog,
    });
    expect(listed.profile).toBe("Builder");
    expect(listed.speedTone).toBe("standard");
    expect(listed.accessibilityLabel).toContain("Builder");

    const unlisted = composerModelText({
      selectedModel: {
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        profileId: "legacy-agent",
      },
      modelName: "GPT-5",
      catalog: opencodeCatalog,
    });
    expect(unlisted.profile).toBe("legacy-agent");
  });

  test("reports fast and ultrafast speed tones and accessible speed labels", () => {
    const codexCatalog: AgentModelCatalog = {
      runtime: CODEX_RUNTIME_DESCRIPTOR,
      models: [
        {
          id: "openai/gpt-5",
          providerId: "openai",
          providerName: "OpenAI",
          modelId: "gpt-5",
          modelName: "GPT-5",
          variants: ["high"],
          speedLevels: [
            { id: "fast", label: "Fast" },
            { id: "ultrafast", label: "Ultrafast" },
          ],
        },
      ],
      defaultModelsByProvider: {},
    };
    const fast = composerModelText({
      selectedModel: {
        runtimeKind: "codex",
        providerId: "openai",
        modelId: "gpt-5",
        speed: "fast",
      },
      modelName: "GPT-5",
      catalog: codexCatalog,
    });
    expect(fast.speedTone).toBe("fast");
    expect(fast.accessibilityLabel).toContain("Speed Fast");

    const ultrafast = composerModelText({
      selectedModel: {
        runtimeKind: "codex",
        providerId: "openai",
        modelId: "gpt-5",
        speed: "ultrafast",
      },
      modelName: "GPT-5",
      catalog: codexCatalog,
    });
    expect(ultrafast.speedTone).toBe("ultrafast");
    expect(ultrafast.accessibilityLabel).toContain("Speed Ultrafast");
  });

  test("shows no effort for a model without effort levels", () => {
    const noEfforts: AgentModelCatalog = {
      ...catalog,
      models: [
        { ...catalog.models[0]!, modelId: "big-pickle", modelName: "Big Pickle", variants: [] },
      ],
    };
    const text = composerModelText({
      selectedModel: {
        runtimeKind: "claude",
        providerId: "anthropic",
        modelId: "big-pickle",
        variant: "default",
      },
      modelName: "Big Pickle",
      catalog: noEfforts,
    });
    expect(text.effort).toBeNull();
    expect(text.accessibilityLabel).toBe("Select model, Claude, Big Pickle");
  });

  test("shows the model ID of a model that the catalog does not have", () => {
    expect(
      composerModelText({
        selectedModel: { runtimeKind: "claude", providerId: "openai", modelId: "gpt-5" },
        modelName: undefined,
        catalog,
      }),
    ).toMatchObject({ label: "gpt-5", effort: null, profile: null, speedTone: "standard" });
  });
});

describe("pendingSendWarnings", () => {
  test("shows the save warning of each pending group that did not save", () => {
    expect(
      pendingSendWarnings([
        {
          key: "review_comments",
          count: 2,
          accessibleLabel: "2 pending review comments",
          warning: "These comments are not saved for this session.",
        },
      ]),
    ).toEqual([
      { key: "review_comments", warning: "These comments are not saved for this session." },
    ]);
    expect(
      pendingSendWarnings([
        { key: "review_comments", count: 1, accessibleLabel: "1 pending review comment" },
      ]),
    ).toEqual([]);
  });
});
