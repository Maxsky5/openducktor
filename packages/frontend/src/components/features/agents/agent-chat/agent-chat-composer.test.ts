import { catalogModel } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { describe, expect, test } from "bun:test";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  DEFAULT_CHAT_SETTINGS,
  OPENCODE_RUNTIME_DESCRIPTOR,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { fireEvent, render as renderView, waitFor } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { act, createElement, type ReactElement } from "react";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { steerShortcutLabel } from "@/lib/steer-shortcut";
import type { AgentChatComposerModel } from "./agent-chat.types";
import {
  AgentChatComposer,
  buildModel as buildSharedModel,
  type ComposerModelOverrides,
  queueModel,
  patchModel,
} from "./agent-chat-composer-test-helpers";
import { buildModelSelection } from "./agent-chat-test-fixtures";

const render = (element: ReactElement) => renderView(element, { wrapper: QueryProvider });

const renderToStaticMarkup = (element: ReactElement): string =>
  renderMarkup(createElement(QueryProvider, null, element));

const readComposerCard = (html: string): Element =>
  requireComposerCard(new DOMParser().parseFromString(html, "text/html").body);

const requireComposerCard = (root: ParentNode): Element => {
  const card = root.querySelector("form > div");
  if (!card) throw new Error("Expected the composer card");
  return card;
};

const baseModelPicker = buildSharedModel().modelControls.modelPicker;
/** An OpenCode session that can stop, with the catalog of its model. */
const buildModel = (overrides: ComposerModelOverrides = {}): AgentChatComposerModel =>
  patchModel(
    buildSharedModel({
      activity: {
        accentColor: "#d97706",
        contextUsage: { totalTokens: 45_000, contextWindow: 200_000, outputLimit: 8_000 },
        canStopSession: true,
      },
      modelControls: {
        modelPicker: {
          ...baseModelPicker,
          runtimes: [
            {
              descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
              isEnabledForFavorites: true,
              resource: {
                status: "ready" as const,
                catalog: {
                  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
                  models: [
                    catalogModel("openai", "OpenAI", "gpt-5.3-codex", "GPT-5.3 Codex", {
                      variants: ["high"],
                    }),
                  ],
                  defaultModelsByProvider: { openai: "gpt-5.3-codex" },
                },
              },
            },
          ],
          value: {
            runtimeKind: "opencode" as const,
            providerId: "openai",
            modelId: "gpt-5.3-codex",
          },
        },
      },
    }),
    overrides,
  );

const queuedFollowUp = queueModel(["Queued follow-up"], async () => {}).delivery.messageQueue;

const buildCodexModelSelectionWithoutProfile = () => {
  const { profileId: _profileId, ...selection } = buildModelSelection({ runtimeKind: "codex" });
  return selection;
};

const codexModelPicker = (
  modelFields: Partial<AgentModelCatalog["models"][number]> = {},
): AgentChatComposerModel["modelControls"]["modelPicker"] => ({
  ...buildModel().modelControls.modelPicker,
  runtimes: [
    {
      descriptor: CODEX_RUNTIME_DESCRIPTOR,
      isEnabledForFavorites: true,
      resource: {
        status: "ready",
        catalog: {
          runtime: CODEX_RUNTIME_DESCRIPTOR,
          models: [
            catalogModel("openai", "OpenAI", "gpt-5.3-codex", "GPT-5.3 Codex", {
              variants: ["high"],
              ...modelFields,
            }),
          ],
          defaultModelsByProvider: { openai: "gpt-5.3-codex" },
        },
      },
    },
  ],
  value: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5.3-codex" },
});

describe("AgentChatComposer", () => {
  test("keeps the unified model picker opening above the composer when there is little space above", async () => {
    const view = render(
      createElement(AgentChatComposer, {
        model: buildModel(),
      }),
    );
    const viewport = document.documentElement;
    const heightDescriptor = Object.getOwnPropertyDescriptor(viewport, "clientHeight");
    Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 768 });
    try {
      await waitFor(
        () =>
          expect(
            document.activeElement === view.container.querySelector("[data-composer-editor]"),
          ).toBe(true),
        { timeout: 300 },
      );
      const trigger = view.container.querySelector<HTMLButtonElement>(
        'button[aria-label^="Select model,"]',
      );
      if (!trigger) throw new Error("Expected the unified model picker trigger");
      for (let opening = 0; opening < 2; opening += 1) {
        await act(async () => fireEvent.click(trigger));
        const popup = await waitFor(
          () => {
            const content = document.querySelector<HTMLElement>('[data-slot="popover-content"]');
            if (!content) throw new Error("Expected an open composer picker");
            expect(content.parentElement?.style.transform).not.toBe("translate(0, -200%)");
            expect(content.getAttribute("data-side")).toBe("top");
            return content;
          },
          { timeout: 300 },
        );
        await act(async () => fireEvent.keyDown(popup, { key: "Escape" }));
      }
    } finally {
      view.unmount();
      if (heightDescriptor) Object.defineProperty(viewport, "clientHeight", heightDescriptor);
      else Reflect.deleteProperty(viewport, "clientHeight");
    }
  });

  test("renders the unified model picker and send controls", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatComposer, {
        model: buildModel(),
      }),
    );

    expect(html).toContain("Send message");
    expect(html).toContain("Stop session");
    expect(html).toContain('aria-label="Session context: 22.5% used, 45K tokens"');
    expect(html).toContain(
      "Select model, OpenCode, Hephaestus (Deep Agent), GPT-5.3 Codex, Effort high",
    );
    expect(html).toContain("high");
  });

  test("shows keyboard focus on the borderless model trigger with a neutral ring", () => {
    const view = render(createElement(AgentChatComposer, { model: buildModel() }));
    try {
      const trigger = view.container.querySelector<HTMLButtonElement>(
        'button[aria-label^="Select model,"]',
      );
      expect(trigger).not.toBeNull();
      expect(trigger?.className).toContain("!border-transparent");
      expect(trigger?.className).toContain("focus-visible:ring-2");
      expect(trigger?.className).toContain("focus-visible:ring-ring");
      expect(trigger?.className).not.toContain("focus-visible:ring-0");
    } finally {
      view.unmount();
    }
  });

  test("hides stop and context widgets when not available", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatComposer, {
        model: buildModel({ activity: { contextUsage: null, canStopSession: false } }),
      }),
    );

    expect(html).not.toContain("Stop session");
    expect(html).not.toContain("Session context:");
  });

  test("hides the agent profile label when runtime profiles are unsupported", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatComposer, {
        model: buildModel({
          modelControls: {
            selectedModelSelection: buildCodexModelSelectionWithoutProfile(),
            modelPicker: codexModelPicker(),
          },
        }),
      }),
    );

    expect(html).not.toContain("Hephaestus (Deep Agent)");
    expect(html).toContain("GPT-5.3 Codex");
  });

  test("stop button is enabled when session is working even when sends are otherwise disabled", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatComposer, {
        model: buildModel({
          activity: { isInteractionEnabled: false, canStopSession: true, isSessionWorking: true },
        }),
      }),
    );

    expect(html).toContain("Stop session");
    expect(html).not.toContain('aria-label="Stop session" disabled');
  });

  test.each<[string, Partial<AgentChatComposerModel["activity"]>, boolean]>([
    ["background work", { isSessionWorking: true, foregroundTurnActive: false }, false],
    ["a foreground turn", { isSessionWorking: true, foregroundTurnActive: true }, false],
    ["pending input", { isSessionWorking: true, isWaitingInput: true }, false],
    ["a session that reopens", { isStarting: true }, true],
    [
      "a first message that starts its session",
      { isStarting: true, startsFirstMessage: true },
      false,
    ],
    ["read-only", { isReadOnly: true }, true],
    ["unavailable", { isInteractionEnabled: false }, true],
  ])("sets settings availability during %s", (_name, state, disabled) => {
    const baseModel = buildModel();
    const html = renderToStaticMarkup(
      createElement(AgentChatComposer, {
        model: patchModel(baseModel, {
          activity: state,
          modelControls: {
            modelPicker: {
              ...baseModel.modelControls.modelPicker,
              selectionPolicy: {
                kind: "runtime_locked",
                runtimeKind: "opencode",
                reason: "An existing session cannot change runtime.",
              },
            },
            speed: {
              key: "session",
              choice: "standard",
              levels: [{ id: "fast", label: "Fast" }],
              blockedReason: undefined,
              pending: false,
              disabled: false,
              error: null,
              onChange: () => {},
            },
          },
        }),
      }),
    );
    const card = readComposerCard(html);
    const trigger = card.querySelector('button[aria-label^="Select model,"]');
    expect(trigger?.getAttribute("aria-disabled")).toBe(String(disabled));
    if (state.isSessionWorking) {
      expect(card.querySelector('[aria-label="Stop session"]')?.hasAttribute("disabled")).toBe(
        false,
      );
      expect(card.querySelector(".odt-border-ray") !== null).toBe(!state.isWaitingInput);
    }
  });

  // The reference keys stay, so the composer still teaches them while the agent works.
  for (const steerMessagesByDefault of [false, true]) {
    test.each<[string, ComposerModelOverrides, string]>([
      [
        "a working session",
        { activity: { isSessionWorking: true } },
        steerMessagesByDefault
          ? `@ for files; / for commands; Enter to steer; ${steerShortcutLabel()} to queue`
          : `@ for files; / for commands; Enter to queue; ${steerShortcutLabel()} to steer`,
      ],
      [
        "a working session that cannot steer",
        {
          activity: { isSessionWorking: true },
          delivery: { steerBlockedReason: "OpenCode 1.0.0 cannot steer running work." },
        },
        steerMessagesByDefault
          ? `@ for files; / for commands; ${steerShortcutLabel()} to queue`
          : "@ for files; / for commands; Enter to queue",
      ],
      [
        "an idle session with queued messages",
        { delivery: { messageQueue: queuedFollowUp } },
        steerMessagesByDefault
          ? `@ for files; / for commands; Enter to send now; ${steerShortcutLabel()} to queue`
          : `@ for files; / for commands; Enter to queue; ${steerShortcutLabel()} to send now`,
      ],
      [
        "background-only running with queued messages",
        {
          activity: { isSessionWorking: true, foregroundTurnActive: false },
          delivery: { messageQueue: queuedFollowUp },
        },
        steerMessagesByDefault
          ? `@ for files; / for commands; Enter to send now; ${steerShortcutLabel()} to queue`
          : `@ for files; / for commands; Enter to queue; ${steerShortcutLabel()} to send now`,
      ],
      [
        "the gap between two goal turns with queued messages",
        {
          activity: {
            isSessionWorking: true,
            foregroundTurnActive: false,
            goalRow: {
              objective: "Ship",
              status: "active",
              statusLabel: "Active",
              tone: "info",
              detail: null,
              actions: ["pause", "clear"],
              pendingAction: null,
              error: null,
              onAction: () => {},
            },
          },
          delivery: { messageQueue: queuedFollowUp },
        },
        steerMessagesByDefault
          ? `@ for files; / for commands; Enter to steer; ${steerShortcutLabel()} to queue`
          : `@ for files; / for commands; Enter to queue; ${steerShortcutLabel()} to steer`,
      ],
      ["an idle session without queued messages", {}, "@ for files; / for commands"],
    ])("names the queue keys in the placeholder for %s", (_name, overrides, placeholder) => {
      // The queued message list reads its edit drafts from the host connection.
      const { container } = render(
        createElement(
          ClientConnectionProvider,
          { connection: createTestClientConnection() },
          createElement(AgentChatComposer, {
            settings: { ...DEFAULT_CHAT_SETTINGS, steerMessagesByDefault },
            model: buildModel(overrides),
          }),
        ),
      );

      const card = requireComposerCard(container);
      // The placeholder shows beside the empty editing host.
      expect(
        card.querySelector('[aria-label="Message composer"]')?.closest(".grid")?.textContent,
      ).toBe(placeholder);
      expect(card.querySelector('[aria-label="Send message"]')).not.toBeNull();
      expect(container.textContent?.includes("Queued follow-up")).toBe(
        overrides.delivery?.messageQueue !== undefined,
      );
    });
  }

  test("shows the background task bar above the composer, and hides it when read-only", () => {
    const backgroundTasks = {
      rows: [
        {
          taskId: "task-1",
          kind: "command" as const,
          kindLabel: "Command",
          title: "bun test",
          description: null,
          stop: { control: { label: "Stop" as const, busy: false }, note: null },
          confirmation: { title: "Stop this command?", description: "", confirmLabel: "Stop" },
        },
      ],
      onStop: () => {},
    };
    const html = renderToStaticMarkup(
      createElement(AgentChatComposer, { model: buildModel({ activity: { backgroundTasks } }) }),
    );
    expect(html).toContain('aria-label="Background tasks"');
    expect(html).toContain("1 background task");

    const readOnly = renderToStaticMarkup(
      createElement(AgentChatComposer, {
        model: buildModel({ activity: { backgroundTasks, isReadOnly: true } }),
      }),
    );
    expect(readOnly).not.toContain('aria-label="Background tasks"');
  });

  test("disables send when input is blank", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatComposer, {
        model: buildModel({}),
      }),
    );

    expect(html).toContain('aria-label="Send message" disabled');
  });

  test("keeps send enabled for caller-owned pending send items when the draft is empty", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatComposer, {
        model: buildModel({
          delivery: {
            pendingSendItems: [
              { key: "review_comments", count: 3, accessibleLabel: "3 pending review comments" },
            ],
          },
        }),
      }),
    );

    expect(html).not.toContain('aria-label="Send message" disabled');
  });

  test.each([false, true])(
    "shows the speed icon in the merged trigger and keeps send open while pending=%s",
    (pending) => {
      const html = renderToStaticMarkup(
        createElement(AgentChatComposer, {
          model: buildModel({
            delivery: {
              pendingSendItems: [
                { key: "review_comments", count: 1, accessibleLabel: "1 pending review comment" },
              ],
            },
            modelControls: {
              selectedModelSelection: buildCodexModelSelectionWithoutProfile(),
              modelPicker: codexModelPicker({ speedLevels: [{ id: "fast", label: "Fast" }] }),
              speed: {
                key: "session",
                choice: "fast",
                levels: [{ id: "fast", label: "Fast" }],
                blockedReason: undefined,
                pending,
                disabled: false,
                error: null,
                onChange: () => {},
              },
            },
          }),
        }),
      );

      expect(html).toContain("Speed Fast");
      expect(html).toContain('data-slot="trigger-speed"');
      // The send waits for the speed write itself, so a pending change does not block it.
      expect(html).not.toContain('aria-label="Send message" disabled');
      // A speed change must not lock the unified trigger.
      expect(html).not.toContain("Model selection is unavailable right now.");
    },
  );

  test("warns when pending comments are not saved for later", () => {
    const { container } = render(
      createElement(AgentChatComposer, {
        model: buildModel({
          delivery: {
            pendingSendItems: [
              {
                key: "review_comments",
                count: 2,
                accessibleLabel: "2 pending review comments",
                warning: "These comments are not saved for this session.",
              },
            ],
          },
        }),
      }),
    );

    const card = requireComposerCard(container);
    const warning = card.querySelector('[data-testid="agent-chat-pending-items-warning"]');
    const editor = card.querySelector('[aria-label="Message composer"]');
    expect(warning?.textContent).toBe("These comments are not saved for this session.");
    expect(editor).not.toBeNull();
    expect(
      warning && editor
        ? warning.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING
        : 0,
    ).toBeTruthy();
  });

  test("hides the warning when there are no pending comments", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatComposer, {
        model: buildModel({
          delivery: {
            pendingSendItems: [
              {
                key: "review_comments",
                count: 0,
                accessibleLabel: "0 pending review comments",
                warning: "These comments are not saved for this session.",
              },
            ],
          },
        }),
      }),
    );

    expect(html).not.toContain("agent-chat-pending-items-warning");
  });

  test("renders a colored border ray while the session is working", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatComposer, {
        model: buildModel({ activity: { isSessionWorking: true } }),
      }),
    );

    expect(html).toContain('class="odt-border-ray"');
    expect(html).toContain("--odt-border-ray-color:#d97706");
  });

  test("uses the waiting-input shell and suppresses the border ray while input is pending", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatComposer, {
        model: buildModel({
          activity: {
            isSessionWorking: true,
            isWaitingInput: true,
            waitingInputPlaceholder: "Answer the pending question above to continue",
          },
        }),
      }),
    );

    const card = readComposerCard(html);
    expect(card.className).toContain("odt-waiting-input-card");
    expect(card.className).not.toContain("bg-chat-surface/60");
    expect(html).toContain("Answer the pending question above to continue");
    expect(html).toContain('aria-label="Send message" disabled');
    expect(html).not.toContain("Enter to queue");
    expect(html).not.toContain('class="odt-border-ray"');
  });

  test("renders read-only mode when selected role is unavailable", () => {
    const html = renderToStaticMarkup(
      createElement(AgentChatComposer, {
        model: buildModel({
          activity: {
            isReadOnly: true,
            readOnlyReason: "Planner is unavailable for this task right now.",
          },
        }),
      }),
    );

    expect(html).toContain("Planner is unavailable for this task right now.");
    expect(html).toContain('aria-label="Send message" disabled');
  });
});
