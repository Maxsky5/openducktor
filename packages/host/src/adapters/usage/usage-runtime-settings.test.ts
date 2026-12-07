import { describe, expect, test } from "bun:test";
import {
  createUsageRuntimeSettingsGate,
  matchesRuntimeSet,
  sameRuntimeSet,
} from "./usage-runtime-settings";

describe("createUsageRuntimeSettingsGate", () => {
  test("treats runtime sets as order-independent and ignores unchanged local updates", () => {
    const gate = createUsageRuntimeSettingsGate();
    expect(sameRuntimeSet(["claude", "codex"], ["codex", "claude"])).toBe(true);
    expect(
      matchesRuntimeSet(["claude", "codex"], {
        runtimes: ["claude"],
        enabledRuntimes: ["codex", "claude"],
      }),
    ).toBe(true);

    expect(gate.applyLocalUpdate(["claude", "codex"])).toEqual({
      runtimes: ["claude", "codex"],
      sourceIds: null,
    });
    const versionAfterFirst = gate.snapshotVersion();
    expect(gate.applyLocalUpdate(["codex", "claude"])).toBeNull();
    expect(gate.snapshotVersion()).toBe(versionAfterFirst);
  });

  test("rejects delayed reads that disagree with a newer local update, and admits fresh external edits", () => {
    const gate = createUsageRuntimeSettingsGate();
    const versionBeforeSave = gate.snapshotVersion();
    gate.applyLocalUpdate(["claude", "codex"]);
    const versionAfterSave = gate.snapshotVersion();

    // Delayed read started before the local settings save is rejected.
    expect(
      gate.admitRead(versionBeforeSave, {
        runtimes: ["claude"],
        enabledRuntimes: ["claude"],
      }),
    ).toEqual({ kind: "rejected" });
    expect(gate.enabledRuntimes()).toEqual(["claude", "codex"]);

    // Fresh read observed after the local save adopts external config edits and advances version.
    expect(
      gate.admitRead(versionAfterSave, {
        runtimes: ["claude"],
        enabledRuntimes: ["claude"],
      }),
    ).toEqual({ kind: "admitted", updatedRuntimes: ["claude"], updatedSourceIds: null });
    expect(gate.enabledRuntimes()).toEqual(["claude"]);

    // A concurrent read from before that external-edit promotion is now rejected.
    expect(
      gate.admitRead(versionAfterSave, {
        runtimes: ["claude", "codex"],
        enabledRuntimes: ["claude", "codex"],
      }),
    ).toEqual({ kind: "rejected" });
  });

  test("admits concurrent reads that agree with the authoritative runtime set", () => {
    const gate = createUsageRuntimeSettingsGate();
    const initialVersion = gate.snapshotVersion();
    expect(
      gate.admitRead(initialVersion, {
        runtimes: ["claude", "codex"],
        enabledRuntimes: ["claude", "codex"],
      }),
    ).toEqual({ kind: "admitted", updatedRuntimes: ["claude", "codex"], updatedSourceIds: null });

    // A second read opened at the same initial version with the matching runtime set still succeeds.
    expect(
      gate.admitRead(initialVersion, {
        runtimes: ["claude"],
        enabledRuntimes: ["codex", "claude"],
      }),
    ).toEqual({ kind: "admitted", updatedRuntimes: null, updatedSourceIds: null });
  });

  test("syncs observed settings only when no newer local update ran", () => {
    const gate = createUsageRuntimeSettingsGate();
    const version = gate.snapshotVersion();
    gate.applyLocalUpdate(["claude"]);

    expect(gate.syncObserved(version, [])).toBeNull();
    expect(gate.enabledRuntimes()).toEqual(["claude"]);

    expect(gate.syncObserved(gate.snapshotVersion(), [])).toEqual({
      runtimes: [],
      sourceIds: null,
    });
    expect(gate.enabledRuntimes()).toEqual([]);
  });

  test("rejects inconsistent read selections whose runtimes fall outside enabledRuntimes", () => {
    const gate = createUsageRuntimeSettingsGate();
    expect(
      gate.admitRead(gate.snapshotVersion(), {
        runtimes: ["codex"],
        enabledRuntimes: ["claude"],
      }),
    ).toEqual({ kind: "rejected" });
    expect(gate.enabledRuntimes()).toBeNull();
  });
});
