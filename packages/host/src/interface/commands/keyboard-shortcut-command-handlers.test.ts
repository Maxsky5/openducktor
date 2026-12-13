import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { describe, expect, test } from "bun:test";
import type { ShortcutPreferences } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  createEffectHostCommandRouter,
  toPromiseHostCommandRouter,
} from "../router/host-command-router";
import { createKeyboardShortcutCommandHandlers } from "./keyboard-shortcut-command-handlers";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const createRouter = () => {
  const saved: ShortcutPreferences[] = [];
  const router = toPromiseHostCommandRouter(
    createEffectHostCommandRouter({
      runnerId: TEST_RUNNER_ID,
      handlers: createKeyboardShortcutCommandHandlers({
        read: () => Effect.succeed({ version: 1, overrides: {} }),
        save: (preferences) =>
          Effect.sync(() => {
            saved.push(preferences);
            return preferences;
          }),
      }),
    }),
  );
  return { router, saved };
};

describe("createKeyboardShortcutCommandHandlers", () => {
  test("reads preferences and rejects arguments", async () => {
    const { router } = createRouter();
    expect(await invokeHostCommand(router, "workspace_get_keyboard_shortcuts")).toEqual({
      version: 1,
      overrides: {},
    });
    await expect(
      invokeHostCommand(router, "workspace_get_keyboard_shortcuts", { unexpected: true }),
    ).rejects.toThrow("workspace_get_keyboard_shortcuts does not accept arguments.");
  });

  test("validates preferences before it saves them", async () => {
    const { router, saved } = createRouter();
    await expect(
      invokeHostCommand(router, "workspace_save_keyboard_shortcuts", {}),
    ).rejects.toThrow("workspace_save_keyboard_shortcuts expects argument 'preferences'.");
    await expect(
      invokeHostCommand(router, "workspace_save_keyboard_shortcuts", {
        preferences: { version: 99, overrides: {} },
      }),
    ).rejects.toThrow();
    expect(saved).toEqual([]);
    const preferences: ShortcutPreferences = { version: 1, overrides: { palette: null } };
    expect(
      await invokeHostCommand(router, "workspace_save_keyboard_shortcuts", { preferences }),
    ).toEqual(preferences);
    expect(saved).toEqual([preferences]);
  });
});
