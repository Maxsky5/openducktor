import { describe, expect, test } from "bun:test";
import {
  sessionDirectoryEntrySubtitle,
  sessionDirectoryMenuItem,
  sessionDirectoryMenuSubtitle,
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

describe("sessionDirectoryMenuItem and sessionDirectoryMenuSubtitle", () => {
  const now = Date.parse("2026-12-01T00:06:00.000Z");
  const base = {
    workspaceName: "fairnest",
    lastActivityAt: "2026-12-01T00:00:00.000Z",
  };

  test("shows role label and sequence number with This task badge for current-task sessions", () => {
    const entry = {
      ...base,
      kind: "task" as const,
      displayName: "Add Facebook login · Spec",
      roleLabel: "Spec",
      roleSessionNumber: 2,
      inCurrentContext: true,
    };
    expect(sessionDirectoryMenuItem(entry)).toEqual({
      title: "Spec #2",
      badge: "This task",
      inCurrentContext: true,
    });
    expect(sessionDirectoryMenuSubtitle(entry, now)).toBe("6m ago");
  });

  test("shows compact parent short title for current-task side chats and This chat for workspace chat families", () => {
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
      badge: "This task",
      inCurrentContext: true,
    });
    expect(sessionDirectoryMenuSubtitle(taskSideChat, now)).toBe("Side chat of Spec #2 · 6m ago");

    const parentChat = {
      ...base,
      kind: "workspace" as const,
      displayName: "Discuss auth flow",
      inCurrentContext: true,
    };
    expect(sessionDirectoryMenuItem(parentChat)).toEqual({
      title: "Discuss auth flow",
      badge: "This chat",
      inCurrentContext: true,
    });
    expect(sessionDirectoryMenuSubtitle(parentChat, now)).toBe("Parent chat · 6m ago");

    const otherTask = {
      ...base,
      kind: "task" as const,
      displayName: "Add Github login · Planner",
      roleLabel: "Planner",
      roleSessionNumber: 1,
    };
    expect(sessionDirectoryMenuItem(otherTask)).toEqual({
      title: "Add Github login · Planner",
      badge: null,
      inCurrentContext: false,
    });
    expect(sessionDirectoryMenuSubtitle(otherTask, now)).toBe("fairnest · Task session · 6m ago");
  });
});
