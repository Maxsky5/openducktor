import { describe, expect, test } from "bun:test";
import { createHostRuntimeStatusFixture } from "../test-support/shared-test-fixtures";
import {
  formatHarnessAndProfileName,
  formatRuntimeHandoffLabels,
  formatRuntimeProfileLabel,
  resolveKnownRuntimeProfiles,
  resolveSessionProfileBadge,
  runtimeProfilesOfSnapshot,
  toProfileById,
  toStatusByProfileId,
} from "./runtime-profile-labels";

describe("runtime-profile-labels", () => {
  test("projects legacy snapshots without runtimeProfiles into default profile entries", () => {
    const codexStatus = createHostRuntimeStatusFixture({ kind: "codex" });
    const snapshot = {
      hostInstanceId: "host-1",
      runtimes: [codexStatus],
      mcpBridge: {
        state: "ready" as const,
        hostUrl: "http://127.0.0.1:4000",
        failure: null,
        updatedAt: "2026-10-03T10:00:00.000Z",
        revision: 1,
      },
    };
    const entries = runtimeProfilesOfSnapshot(snapshot);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "codex",
      runtimeKind: "codex",
      name: "Codex",
      removed: false,
      status: codexStatus,
    });
    expect(toProfileById(snapshot).codex?.name).toBe("Codex");
    expect(toStatusByProfileId(snapshot).codex).toEqual(codexStatus);
  });

  test("shows harness label only for single non-removed default profile", () => {
    const formatted = formatRuntimeProfileLabel({
      runtimeKind: "codex",
      runtimeProfileId: "codex",
      profiles: [{ id: "codex", runtimeKind: "codex", name: "Codex", removed: false }],
    });
    expect(formatted).toEqual({
      label: "Codex",
      profileName: "Codex",
      harnessLabel: "Codex",
      showProfileName: false,
      removed: false,
    });
  });

  test("shows harness and profile name when harness has two or more active profiles", () => {
    const profiles = [
      { id: "codex", runtimeKind: "codex" as const, name: "Personal", removed: false },
      { id: "codex-work", runtimeKind: "codex" as const, name: "Work", removed: false },
    ];
    expect(
      formatRuntimeProfileLabel({
        runtimeKind: "codex",
        runtimeProfileId: "codex",
        profiles,
      }),
    ).toMatchObject({
      label: "Codex · Personal",
      showProfileName: true,
      removed: false,
    });
    expect(
      formatRuntimeProfileLabel({
        runtimeKind: "codex",
        runtimeProfileId: "codex-work",
        profiles,
      }),
    ).toMatchObject({
      label: "Codex · Work",
      showProfileName: true,
      removed: false,
    });
  });

  test("always marks removed profiles and shows their profile name", () => {
    const formatted = formatRuntimeProfileLabel({
      runtimeKind: "claude",
      runtimeProfileId: "claude-work",
      profiles: [
        { id: "claude", runtimeKind: "claude", name: "Claude Code", removed: false },
        { id: "claude-work", runtimeKind: "claude", name: "Work", removed: true },
      ],
    });
    expect(formatted).toEqual({
      label: "Claude · Work",
      profileName: "Work",
      harnessLabel: "Claude",
      showProfileName: true,
      removed: true,
    });
  });

  test("forces profile names for same-harness handoffs", () => {
    const handoff = formatRuntimeHandoffLabels({
      fromKind: "codex",
      fromProfileId: "codex",
      toKind: "codex",
      toProfileId: "codex-work",
      profiles: [
        { id: "codex", runtimeKind: "codex", name: "Personal", removed: false },
        { id: "codex-work", runtimeKind: "codex", name: "Work", removed: false },
      ],
    });
    expect(handoff.sameHarness).toBe(true);
    expect(handoff.source).toMatchObject({ label: "Codex · Personal", showProfileName: true });
    expect(handoff.destination).toMatchObject({ label: "Codex · Work", showProfileName: true });
    expect(handoff.compactSourceLabel).toBe("Personal");
    expect(handoff.compactDestinationLabel).toBe("Work");
  });

  test("uses full harness labels for cross-harness compact handoff labels", () => {
    const handoff = formatRuntimeHandoffLabels({
      fromKind: "codex",
      fromProfileId: "codex-work",
      toKind: "claude",
      toProfileId: "claude",
      profiles: [
        { id: "codex", runtimeKind: "codex", name: "Personal", removed: false },
        { id: "codex-work", runtimeKind: "codex", name: "Work", removed: false },
        { id: "claude", runtimeKind: "claude", name: "Claude", removed: false },
      ],
    });
    expect(handoff.sameHarness).toBe(false);
    expect(handoff.compactSourceLabel).toBe("Codex · Work");
    expect(handoff.compactDestinationLabel).toBe("Claude");
  });

  test("joins harness and profile name with canonical separator and case-insensitive dedupe", () => {
    expect(formatHarnessAndProfileName("Codex", "Work")).toBe("Codex · Work");
    expect(formatHarnessAndProfileName("Codex", " codex ")).toBe("Codex");
    expect(formatHarnessAndProfileName("Codex", "")).toBe("Codex");
    expect(formatHarnessAndProfileName("Codex", null)).toBe("Codex");
  });

  test("resolves known runtime profiles with synthetic defaults for missing definitions", () => {
    const known = resolveKnownRuntimeProfiles(
      [
        {
          id: "codex-work",
          runtimeKind: "codex",
          name: "Work",
          removed: false,
          revision: 2,
          status: null,
        },
        {
          id: "codex",
          runtimeKind: "codex",
          name: "Personal",
          removed: false,
          revision: 2,
          status: null,
        },
        {
          id: "codex-old",
          runtimeKind: "codex",
          name: "Old",
          removed: true,
          revision: 2,
          status: null,
        },
      ],
      [
        { kind: "opencode", label: "OpenCode" },
        { kind: "codex", label: "Codex" },
      ],
    );
    expect(known.map((entry) => ({ id: entry.id, name: entry.name }))).toEqual([
      { id: "opencode", name: "OpenCode" },
      { id: "codex", name: "Personal" },
      { id: "codex-work", name: "Work" },
    ]);
  });

  test("resolves session profile badge across single, multi-profile, and removed profiles", () => {
    const profiles = [
      { id: "codex", runtimeKind: "codex" as const, name: "Personal", removed: false },
      { id: "codex-work", runtimeKind: "codex" as const, name: "Work", removed: false },
      { id: "claude-old", runtimeKind: "claude" as const, name: "Legacy", removed: true },
    ];
    expect(resolveSessionProfileBadge({ runtimeKind: "opencode", profiles })).toEqual({
      kind: "none",
      runtimeLabel: "OpenCode",
      ariaLabel: "OpenCode runtime",
    });
    expect(
      resolveSessionProfileBadge({
        runtimeKind: "codex",
        runtimeProfileId: "codex-work",
        profiles,
      }),
    ).toEqual({
      kind: "profile",
      text: "Work",
      title: "Work",
      runtimeLabel: "Codex · Work",
      ariaLabel: "Codex · Work runtime",
    });
    expect(
      resolveSessionProfileBadge({
        runtimeKind: "claude",
        runtimeProfileId: "claude-old",
        profiles,
      }),
    ).toEqual({
      kind: "removed",
      text: "Removed",
      title: "Legacy (Removed)",
      runtimeLabel: "Claude · Legacy",
      ariaLabel: "Claude · Legacy runtime (Removed)",
    });
  });
});
