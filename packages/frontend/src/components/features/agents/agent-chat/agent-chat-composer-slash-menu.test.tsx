import { describe, expect, mock, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { AgentChatComposerSlashMenu } from "./agent-chat-composer-slash-menu";

const COMMANDS = [
  {
    id: "one",
    trigger: "one",
    title: "one",
    description: "First command",
    hints: [],
  },
  {
    id: "two",
    trigger: "two",
    title: "two",
    description: "Second command",
    hints: [],
  },
];

const LISTBOX_ID = "slash-listbox";

describe("AgentChatComposerSlashMenu", () => {
  test("renders active command with selected-surface styling and pointer cursor", () => {
    render(
      <AgentChatComposerSlashMenu
        listboxId={LISTBOX_ID}
        menuKey="open"
        commands={COMMANDS}
        activeIndex={0}
        slashCommandsError={null}
        isSlashCommandsLoading={false}
        onRetry={null}
        onSelectCommand={() => {}}
      />,
    );

    const listbox = screen.getByRole("listbox", { name: "Slash commands" });
    const activeCommand = screen.getByRole("option", { name: /first command/i });

    expect(listbox.id).toBe(LISTBOX_ID);
    expect(activeCommand.className).toContain("bg-selected-surface");
    expect(activeCommand.className).not.toContain("bg-primary/20");
    expect(activeCommand.id).toBe(`${LISTBOX_ID}-option-0`);
    expect(activeCommand.getAttribute("aria-selected")).toBe("true");
    expect(activeCommand.getAttribute("tabindex")).toBe("-1");
  });

  test("shows runtime errors without hiding reusable prompt commands", () => {
    const firstCommand = COMMANDS[0];
    if (!firstCommand) {
      throw new Error("Expected a slash command fixture.");
    }

    render(
      <AgentChatComposerSlashMenu
        listboxId={LISTBOX_ID}
        menuKey="open"
        commands={[{ ...firstCommand, source: "custom" }]}
        activeIndex={0}
        slashCommandsError="Runtime commands failed"
        isSlashCommandsLoading={false}
        onRetry={null}
        onSelectCommand={() => {}}
      />,
    );

    const listbox = screen.getByRole("listbox", { name: "Slash commands" });
    const errorFeedback = screen.getByRole("alert");
    expect(listbox.contains(errorFeedback)).toBe(false);
    expect(listbox.getAttribute("aria-busy")).toBeNull();
    expect(errorFeedback.textContent).toBe("Runtime commands failed");
    expect(screen.getByRole("option", { name: /first command/i })).toBeTruthy();
    expect(screen.getByText("custom")).toBeTruthy();
  });

  test("announces loading in the menu header while the empty listbox is busy", () => {
    render(
      <AgentChatComposerSlashMenu
        listboxId={LISTBOX_ID}
        menuKey="open"
        commands={[]}
        activeIndex={0}
        slashCommandsError={null}
        isSlashCommandsLoading={true}
        onRetry={null}
        onSelectCommand={() => {}}
      />,
    );

    const listbox = screen.getByRole("listbox", { name: "Slash commands" });
    const loadingFeedback = screen.getByRole("status");

    expect(listbox.getAttribute("aria-busy")).toBe("true");
    expect(listbox.contains(loadingFeedback)).toBe(false);
    expect(loadingFeedback.textContent).toBe("Loading slash commands");
  });

  test("retries a failed runtime command read from the error row", () => {
    const onRetry = mock(() => {});
    render(
      <AgentChatComposerSlashMenu
        listboxId={LISTBOX_ID}
        menuKey="open"
        commands={[]}
        activeIndex={0}
        slashCommandsError="Runtime commands failed"
        isSlashCommandsLoading={false}
        onRetry={onRetry}
        onSelectCommand={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test("announces empty feedback outside the controlled listbox", () => {
    render(
      <AgentChatComposerSlashMenu
        listboxId={LISTBOX_ID}
        menuKey="open"
        commands={[]}
        activeIndex={0}
        slashCommandsError={null}
        isSlashCommandsLoading={false}
        onRetry={null}
        onSelectCommand={() => {}}
      />,
    );

    const listbox = screen.getByRole("listbox", { name: "Slash commands" });
    const emptyFeedback = screen.getByRole("status");

    expect(listbox.id).toBe(LISTBOX_ID);
    expect(listbox.children).toHaveLength(0);
    expect(listbox.contains(emptyFeedback)).toBe(false);
    expect(emptyFeedback.textContent).toContain("No slash commands found.");
    expect(emptyFeedback.textContent).toContain("Try a different name or clear your search.");
  });
});
