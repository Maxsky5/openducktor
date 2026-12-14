import { describe, expect, test } from "bun:test";
import {
  sessionDirectoryEntrySubtitle,
  sessionDirectoryMenuActivity,
  sessionDirectoryMenuItem,
} from "./session-directory-presentation";

describe("sessionDirectoryEntrySubtitle", () => {
  test("names the workspace, the kind, and the time since the last activity", () => {
    const now = Date.parse("2026-12-01T00:06:00.000Z");
    const entry = { workspaceName: "fairnest", lastActivityAt: "2026-12-01T00:00:00.000Z" };
    expect(sessionDirectoryEntrySubtitle({ ...entry, kind: "workspace" }, now)).toBe(
      "fairnest · Chat · 6m ago",
    );
    expect(sessionDirectoryEntrySubtitle({ ...entry, kind: "task" }, now)).toBe(
      "fairnest · Task session · 6m ago",
    );
  });
});

describe("sessionDirectoryMenuItem and sessionDirectoryMenuActivity", () => {
  const now = Date.parse("2026-12-01T00:06:00.000Z");
  const base = {
    workspaceName: "fairnest",
    lastActivityAt: "2026-12-01T00:00:00.000Z",
  };

  test("formats current-task root sessions with role number and active status only when live", () => {
    const idleEntry = {
      ...base,
      kind: "task" as const,
      displayName: "Add Facebook login · Spec",
      roleLabel: "Spec",
      roleSessionNumber: 2,
      inCurrentContext: true,
      status: "idle" as const,
    };
    expect(sessionDirectoryMenuItem(idleEntry)).toEqual({
      title: "Spec #2",
      subtitle: null,
    });
    expect(sessionDirectoryMenuActivity(idleEntry, now)).toBe("6m ago");

    expect(sessionDirectoryMenuItem({ ...idleEntry, status: "running" as const })).toEqual({
      title: "Spec #2",
      subtitle: "Running",
    });
  });

  test("formats current-task side chats, current chat families, and other sessions cleanly", () => {
    const taskSideChat = {
      ...base,
      kind: "task" as const,
      displayName: "Check OAuth scopes",
      inCurrentContext: true,
      sideChat: {
        id: "side-1",
        parent: {
          workspaceId: "ws",
          kind: "task" as const,
          taskId: "odt-1",
          role: "spec",
          externalSessionId: "spec-2",
        },
        parentTitle: "Add Facebook login · Spec",
        parentShortTitle: "Spec #2",
      },
    };
    expect(sessionDirectoryMenuItem(taskSideChat)).toEqual({
      title: "Check OAuth scopes",
      subtitle: "Side chat of Spec #2",
    });

    const parentChat = {
      ...base,
      kind: "workspace" as const,
      displayName: "Discuss auth flow",
      inCurrentContext: true,
    };
    expect(sessionDirectoryMenuItem(parentChat)).toEqual({
      title: "Discuss auth flow",
      subtitle: "Parent chat",
    });

    const otherTask = {
      ...base,
      kind: "task" as const,
      displayName: "Add Github login · Planner",
      roleLabel: "Planner",
      roleSessionNumber: 1,
    };
    expect(sessionDirectoryMenuItem(otherTask)).toEqual({
      title: "Add Github login",
      subtitle: "Planner · fairnest",
    });

    const otherChat = {
      ...base,
      kind: "workspace" as const,
      displayName: "Release notes",
    };
    expect(sessionDirectoryMenuItem(otherChat)).toEqual({
      title: "Release notes",
      subtitle: "Chat · fairnest",
    });
  });
});
