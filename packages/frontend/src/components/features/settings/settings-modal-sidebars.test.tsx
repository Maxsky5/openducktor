import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsSidebar } from "./settings-modal-sidebars";

describe("settings modal sidebars", () => {
  test("renders all settings sections including chat", () => {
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
        disabled: false,
        errorCountById,
        onChange: () => {},
      }),
    );

    expect(html).toContain("General");
    expect(html).toContain("Git");
    expect(html).toContain("Agent runtimes");
    expect(html).not.toContain("Models");
    expect(html).toContain("Repositories");
    expect(html).toContain("System prompts");
    expect(html).toContain("Reusable prompts");
    expect(html).toContain("Appearance");
    expect(html).toContain("Sessions");
    expect(html).toContain("Notifications");
    expect(html).toContain("Kanban");
    expect(html).toContain("Autopilot");
  });

  test("renders Appearance directly after General", () => {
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
        disabled: false,
        errorCountById,
        onChange: () => {},
      }),
    );

    expect(html.indexOf("General")).toBeLessThan(html.indexOf("Appearance"));
    expect(html.indexOf("Appearance")).toBeLessThan(html.indexOf("Git"));
  });

  test("renders chat section as active when selected", () => {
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
        section: "chat",
        disabled: false,
        errorCountById,
        onChange: () => {},
      }),
    );

    expect(html).toContain("Sessions");
    expect(html).toContain("Kanban");
  });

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

    expect(html).toContain("disabled");
    expect(html).toContain("Kanban");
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

    expect(html).toContain("Reusable prompts");
    expect(html).toContain("Kanban");
    expect(html).toContain("2");
  });
});
