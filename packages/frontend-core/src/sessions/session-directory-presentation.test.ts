import { describe, expect, test } from "bun:test";
import { sessionDirectoryEntrySubtitle } from "./session-directory-presentation";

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
