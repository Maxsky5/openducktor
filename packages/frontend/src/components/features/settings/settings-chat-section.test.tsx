import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ChatSettings } from "@openducktor/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import {
  REMOTE_COMPOSER_PREDICTIONS_CAPABILITY,
  REMOTE_TOOL_GROUP_VISIBLE_CALLS_CAPABILITY,
} from "@openducktor/contracts";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { createChatSettingsFixture as createChatSettings } from "@/test-utils/shared-test-fixtures";
import { QueryProvider } from "@/test-utils/query-provider";
import { SettingsChatSection } from "./settings-chat-section";

const renderSettingsChatSection = (
  chat: ChatSettings,
  disabled = false,
  connection?: ClientConnection,
): void => {
  render(
    <QueryProvider {...(connection && { connection })}>
      <SettingsChatSection chat={chat} disabled={disabled} onUpdateChat={() => chat} />
    </QueryProvider>,
  );
};

const renderSettingsChatSectionWithUpdates = (chat: ChatSettings) => {
  let latestChat = chat;
  const onUpdateChat = mock((updater: (current: ChatSettings) => ChatSettings): void => {
    latestChat = updater(latestChat);
  });

  render(
    <QueryProvider>
      <SettingsChatSection chat={chat} disabled={false} onUpdateChat={onUpdateChat} />
    </QueryProvider>,
  );

  return {
    onUpdateChat,
    getLatestChat: () => latestChat,
  };
};

const expectSwitchChecked = (name: string, checked: boolean): void => {
  expect(screen.getByRole("switch", { name }).getAttribute("aria-checked")).toBe(
    checked ? "true" : "false",
  );
};

const expectSegmentedOptions = (name: string, labels: string[]): void => {
  const group = screen.getByRole("radiogroup", { name });
  expect(
    within(group)
      .getAllByRole("radio")
      .map((button) => button.textContent),
  ).toEqual(labels);
};

const clickSegmentedOption = (name: string, label: string): void => {
  fireEvent.click(
    within(screen.getByRole("radiogroup", { name })).getByRole("radio", { name: label }),
  );
};

afterEach(() => {
  cleanup();
});

describe("settings chat section", () => {
  test.each([
    ["Steer messages by default", "steerMessagesByDefault", false],
    ["Auto-resume after usage limits", "autoResumeAfterUsageLimits", true],
    ["Suggest next prompt", "composerPredictions", true],
    ["Show thinking messages in session transcripts", "showThinkingMessages", false],
    ["Expand file diffs by default in session transcripts", "expandFileDiffsByDefault", true],
    ["Show conversation minimap beside session transcripts", "showConversationMinimap", true],
    ["Group tool calls in session transcripts", "groupToolCalls", true],
  ] as const)("the switch %s edits only %s, which starts as %p", (name, key, initial) => {
    const chat = createChatSettings();
    const { getLatestChat } = renderSettingsChatSectionWithUpdates(chat);
    expectSwitchChecked(name, initial);
    fireEvent.click(screen.getByRole("switch", { name }));
    expect(getLatestChat()).toEqual({ ...chat, [key]: !initial });
  });
  test("hides next prompt suggestions on a host without the capability", () => {
    const connection = createTestClientConnection({
      host: {
        ...createTestHostConnection(),
        hasCapability: (capability) => capability !== REMOTE_COMPOSER_PREDICTIONS_CAPABILITY,
      },
    });
    renderSettingsChatSection(createChatSettings(), false, connection);
    expect(screen.queryByRole("switch", { name: "Suggest next prompt" })).toBeNull();
    expect(screen.getByRole("switch", { name: "Auto-resume after usage limits" })).toBeDefined();
  });
  test("renders chat settings with thinking messages hidden by default", () => {
    const chatSettings = createChatSettings();

    renderSettingsChatSection(chatSettings);

    expect(screen.getByText("Session settings")).toBeDefined();
    expect(screen.getByText("Show thinking messages")).toBeDefined();
    expect(
      screen.getByText(
        "Thinking messages are hidden by default. When enabled, they will appear in session transcripts after you save settings.",
      ),
    ).toBeDefined();
    expect(screen.getByText("Expand file diffs by default")).toBeDefined();
    expect(screen.getByText(/File diffs in session transcripts will start expanded/)).toBeDefined();
    expect(screen.getByText("Diff style")).toBeDefined();
    expect(screen.getByText("Diff indicators")).toBeDefined();
    expect(screen.getByText("Diff height")).toBeDefined();
    expect(screen.getByText("Line overflow")).toBeDefined();
    expect(screen.getByText("Hunk separators")).toBeDefined();
  });

  test("edits the finished tool call collapse switch, which needs grouped tool calls", () => {
    const chat = createChatSettings();
    const { getLatestChat } = renderSettingsChatSectionWithUpdates(chat);

    const name = "Collapse finished tool call groups in session transcripts";
    expectSwitchChecked(name, true);
    fireEvent.click(screen.getByRole("switch", { name }));
    expect(getLatestChat()).toEqual({ ...chat, collapseFinishedToolCalls: false });

    renderSettingsChatSection(createChatSettings({ groupToolCalls: false }));
    expect(screen.getAllByRole("switch", { name }).at(-1)?.hasAttribute("disabled")).toBe(true);
  });

  test("edits the visible calls of a tool group, which need grouped tool calls", () => {
    const chat = createChatSettings();
    const { getLatestChat } = renderSettingsChatSectionWithUpdates(chat);

    const name = "Visible tool calls in a group";
    const field = screen.getByRole<HTMLInputElement>("spinbutton", { name });
    expect(field.value).toBe("3");
    fireEvent.change(field, { target: { value: "8" } });
    expect(getLatestChat()).toEqual({ ...chat, toolGroupVisibleCalls: 8 });

    cleanup();
    renderSettingsChatSection(createChatSettings({ groupToolCalls: false }));
    expect(screen.getByRole("spinbutton", { name }).hasAttribute("disabled")).toBe(true);
  });

  test("hides the visible calls of a tool group on a host without the capability", () => {
    const connection = createTestClientConnection({
      host: {
        ...createTestHostConnection(),
        hasCapability: (capability) => capability !== REMOTE_TOOL_GROUP_VISIBLE_CALLS_CAPABILITY,
      },
    });
    renderSettingsChatSection(createChatSettings(), false, connection);
    expect(screen.queryByText("Visible tool calls in a group")).toBeNull();
  });

  test("switch is disabled when disabled prop is true", () => {
    const chatSettings = createChatSettings();

    renderSettingsChatSection(chatSettings, true);

    const switches = screen.getAllByRole("switch");
    expect(switches).toHaveLength(8);
    expect(switches.every((control) => control.hasAttribute("disabled"))).toBe(true);
  });

  test("renders every transcript diff setting option", () => {
    const chatSettings = createChatSettings();

    renderSettingsChatSection(chatSettings);

    expectSegmentedOptions("Diff style", ["Split", "Unified"]);
    expectSegmentedOptions("Diff indicators", ["Bars", "Classic", "None"]);
    expectSegmentedOptions("Diff height", ["Full", "Scroll"]);
    expectSegmentedOptions("Line overflow", ["Wrap", "Scroll"]);
    expectSegmentedOptions("Hunk separators", [
      "Line info",
      "Line info basic",
      "Metadata",
      "Simple",
    ]);
  });

  test("marks saved transcript diff setting values as active", () => {
    const chatSettings = createChatSettings({
      diffStyle: "unified",
      diffIndicators: "none",
      diffHeight: "scroll",
      lineOverflow: "scroll",
      hunkSeparators: "simple",
    });

    renderSettingsChatSection(chatSettings);

    expect(
      within(screen.getByRole("radiogroup", { name: "Diff style" }))
        .getByRole("radio", { name: "Unified" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(screen.getByRole("radiogroup", { name: "Diff indicators" }))
        .getByRole("radio", { name: "None" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(screen.getByRole("radiogroup", { name: "Diff height" }))
        .getByRole("radio", { name: "Scroll" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(screen.getByRole("radiogroup", { name: "Line overflow" }))
        .getByRole("radio", { name: "Scroll" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(screen.getByRole("radiogroup", { name: "Hunk separators" }))
        .getByRole("radio", { name: "Simple" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  test("segmented diff setting controls are disabled when disabled prop is true", () => {
    const chatSettings = createChatSettings();

    renderSettingsChatSection(chatSettings, true);

    const optionButtons = screen.getAllByRole("radio");
    expect(optionButtons).toHaveLength(13);
    expect(optionButtons.every((control) => control.hasAttribute("disabled"))).toBe(true);
  });

  test("does not update chat settings when clicking the active segmented option", () => {
    const chatSettings = createChatSettings();
    const { getLatestChat, onUpdateChat } = renderSettingsChatSectionWithUpdates(chatSettings);

    clickSegmentedOption("Diff style", "Split");

    expect(onUpdateChat).not.toHaveBeenCalled();
    expect(getLatestChat()).toEqual(chatSettings);
  });

  test("updates transcript diff settings without dropping unrelated chat settings", () => {
    const chatSettings = createChatSettings({
      showThinkingMessages: true,
      expandFileDiffsByDefault: false,
    });
    const { getLatestChat, onUpdateChat } = renderSettingsChatSectionWithUpdates(chatSettings);

    clickSegmentedOption("Diff style", "Unified");
    clickSegmentedOption("Diff indicators", "Classic");
    clickSegmentedOption("Diff height", "Scroll");
    clickSegmentedOption("Line overflow", "Scroll");
    clickSegmentedOption("Hunk separators", "Metadata");

    expect(onUpdateChat).toHaveBeenCalledTimes(5);
    expect(getLatestChat()).toEqual({
      ...chatSettings,
      diffStyle: "unified",
      diffIndicators: "classic",
      diffHeight: "scroll",
      lineOverflow: "scroll",
      hunkSeparators: "metadata",
    });
  });
});
