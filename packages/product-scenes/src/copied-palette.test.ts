// The actions of the command palette, compared with the shortcut catalogue of the app: the label of
// each action, and the default shortcut that its row shows on each platform.
import { describe, expect, test } from "bun:test";
import { controlKey, MAC_KEYS, PC_KEYS } from "./replicas/keys";
import { SEARCH_ROWS, SUGGESTED } from "./sample/palette";
import { importProduct } from "./test-support/product-source";

type Combination = { key: { kind: string; key: string }; ctrl: boolean; shift: boolean };
type Command = { label: string; defaultKeys: Record<"electron" | "browser", Combination | null> };
type Platform = "darwin" | "linux";

// SAFETY: catalogue.ts exports these functions, and a missing export fails the test.
const { commandDefinition } = await importProduct<{
  commandDefinition: (id: string) => Command;
}>("packages/frontend/src/features/shortcuts/catalogue.ts");
// SAFETY: key-labels.ts exports this function, and a missing export fails the test.
const { shortcutLabel } = await importProduct<{
  shortcutLabel: (combination: Combination, platform: Platform) => string;
}>("packages/frontend-core/src/shortcuts/key-labels.ts");

/** The command of the app behind each action of the palette. */
const COMMANDS = {
  "new-task": "new-task",
  "new-chat": "new-chat",
  "import-chat": "import-chat",
  kanban: "kanban",
  settings: "settings",
  "settings-repos": "settings:repositories",
  "settings-prompts": "settings:prompts",
  archived: "archived-chats",
  refresh: "refresh-tasks",
} as const satisfies Record<string, string>;

const ACTIONS = [...SUGGESTED, ...SEARCH_ROWS].flatMap((row) =>
  row.kind === "action" ? [row] : [],
);

describe("the palette actions copied from the app", () => {
  test.each(Object.entries(COMMANDS))(
    "%s has the label and the shortcut of the app",
    (id, name) => {
      const action = ACTIONS.find((row) => row.id === id);
      const command = commandDefinition(name);
      expect(action?.label).toBe(command.label);
      // The scene shows the desktop app.
      const keys = command.defaultKeys.electron;
      if (!keys) {
        expect(action?.shortcut).toBeUndefined();
        return;
      }
      if (!action?.shortcut) throw new Error(`The palette shows no shortcut for ${id}.`);
      expect(controlKey(MAC_KEYS, action.shortcut)).toBe(shortcutLabel(keys, "darwin"));
      expect(controlKey(PC_KEYS, action.shortcut)).toBe(shortcutLabel(keys, "linux"));
    },
  );
});
