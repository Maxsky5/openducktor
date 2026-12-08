import { describe, expect, test } from "bun:test";
import { formatSharedSettingsFile, parseSharedSettingsText } from "./shared-repo-settings-text";

describe("parseSharedSettingsText", () => {
  test("a valid file keeps its values", () => {
    expect(
      parseSharedSettingsText(
        JSON.stringify({ version: 1, branchPrefix: "team", worktreeCopyPaths: [] }),
      ),
    ).toEqual({
      ok: true,
      values: { version: 1, branchPrefix: "team", worktreeCopyPaths: [] },
    });
  });

  test.each([
    ["{", undefined, "is not valid JSON"],
    [JSON.stringify({ version: 2 }), "version", "newer than this app supports"],
    [JSON.stringify({ version: 1, colour: "red" }), "colour", "invalid value at colour"],
    [
      JSON.stringify({ version: 1, worktreeCopyPaths: ["/etc/passwd"] }),
      "worktreeCopyPaths[0]",
      "relative to the repository root",
    ],
    [
      JSON.stringify({ version: 1, worktreeCopyPaths: [".git/config"] }),
      "worktreeCopyPaths[0]",
      "Git metadata cannot be copied",
    ],
    [
      JSON.stringify({
        version: 1,
        actions: [
          {
            id: "a",
            icon: "play",
            name: "A",
            command: "a",
            runOnWorktreeCreate: false,
            waitBeforeAgentStart: false,
          },
          {
            id: "a",
            icon: "play",
            name: "B",
            command: "b",
            runOnWorktreeCreate: false,
            waitBeforeAgentStart: false,
          },
        ],
      }),
      "actions[1].id",
      "Duplicate action id",
    ],
    [
      JSON.stringify({ version: 1, worktreeCopyPaths: ["../outside"] }),
      "worktreeCopyPaths[0]",
      "inside the repository",
    ],
  ])("names the field and the cause of an invalid file: %s", (text, field, message) => {
    const parsed = parseSharedSettingsText(text);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.problem.path).toBe(".openducktor.json");
    expect(parsed.problem.field).toBe(field);
    expect(parsed.problem.message).toContain(message);
    expect(parsed.problem.nextAction.length).toBeGreaterThan(0);
  });
});

describe("formatSharedSettingsFile", () => {
  test("writes stable text with list order intact", () => {
    const text = formatSharedSettingsFile({
      worktreeCopyPaths: ["b", "a"],
      branchPrefix: "team",
      version: 1,
    });
    expect(text).toBe(
      `${JSON.stringify({ version: 1, branchPrefix: "team", worktreeCopyPaths: ["b", "a"] }, null, 2)}\n`,
    );
  });

  test("writes the fields of each action in a fixed order", () => {
    const text = formatSharedSettingsFile({
      version: 1,
      actions: [
        {
          waitBeforeAgentStart: false,
          runOnWorktreeCreate: true,
          command: "bun install",
          name: "Install",
          icon: "configure",
          id: "install",
        },
      ],
    });
    expect(text).toContain(
      '"id": "install",\n      "icon": "configure",\n      "name": "Install",\n      "command": "bun install"',
    );
  });

  test("keeps an invalid value so that the draft shows it", () => {
    const text = formatSharedSettingsFile({ version: 1, worktreeCopyPaths: ["../outside"] });
    expect(parseSharedSettingsText(text)).toMatchObject({
      ok: false,
      problem: { field: "worktreeCopyPaths[0]" },
    });
  });
});
