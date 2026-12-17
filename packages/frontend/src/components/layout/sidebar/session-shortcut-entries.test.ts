import { expect, test } from "bun:test";
import { sessionShortcutEntries } from "./session-shortcut-entries";
import { navigationModel, NOW, workspaceSessionEntry } from "./session-navigation.test-support";

test("the session shortcuts skip Snoozed, and the numbered jump also skips folded groups", () => {
  const asking = workspaceSessionEntry("asking", { attention: ["question"] });
  const busy = workspaceSessionEntry("busy", { status: { kind: "running" } });
  const idle = workspaceSessionEntry("idle");
  const sleeping = workspaceSessionEntry("sleeping", { snooze: { snoozedAt: NOW, wakeAt: null } });
  const { groups } = navigationModel({
    needs_you: [asking],
    running: [busy],
    recent: [idle],
    snoozed: [sleeping],
  });

  const keys = (entries: readonly { key: string }[]) => entries.map((entry) => entry.key);
  const open = sessionShortcutEntries(groups, new Set());
  expect(keys(open.numberedEntries)).toEqual(keys([asking, busy, idle]));
  expect(keys(open.cyclingEntries)).toEqual(keys([asking, busy, idle]));
  const folded = sessionShortcutEntries(groups, new Set(["running"]));
  expect(keys(folded.numberedEntries)).toEqual(keys([asking, idle]));
  expect(keys(folded.cyclingEntries)).toEqual(keys([asking, busy, idle]));
});
