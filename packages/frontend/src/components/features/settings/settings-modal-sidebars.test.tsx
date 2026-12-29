import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsSidebar } from "./settings-modal-sidebars";

describe("settings modal sidebars", () => {
  test("disables all buttons when disabled prop is true", () => {
    const errorCountById = {
      "keyboard-shortcuts": 0,
      general: 0,
      git: 0,
      repositories: 0,
      prompts: 0,
      "reusable-prompts": 0,
      appearance: 0,
      chat: 0,
      kanban: 0,
      autopilot: 0,
      notifications: 0,
    };

    const html = renderToStaticMarkup(
      createElement(SettingsSidebar, {
        section: "general",
        disabled: true,
        errorCountById,
        onChange: () => {},
      }),
    );

    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) expect(button).toContain(' disabled=""');
  });

  test("displays error count for reusable prompts section when errors exist", () => {
    const errorCountById = {
      "keyboard-shortcuts": 0,
      general: 0,
      git: 0,
      repositories: 0,
      prompts: 0,
      "reusable-prompts": 2,
      appearance: 0,
      chat: 0,
      kanban: 0,
      autopilot: 0,
      notifications: 0,
    };

    const html = renderToStaticMarkup(
      createElement(SettingsSidebar, {
        section: "general",
        disabled: false,
        errorCountById,
        onChange: () => {},
      }),
    );

    const row = html
      .match(/<button.*?<\/button>/g)
      ?.find((button) => button.includes("Reusable prompts"));
    expect(row).toContain(">2 errors</span>");
  });
});
