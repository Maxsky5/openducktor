import { describe, expect, test } from "bun:test";
import type { WorkspaceSessionLocation } from "@openducktor/contracts";
import { DEFAULT_WORKSPACE_SESSION_DRAFT_OPTIONS } from "../drafts/new-workspace-session-draft-store";
import { sessionDraftStartFolder, sessionWorkFolder } from "./session-work-folder";

const draftFolders = (
  location: WorkspaceSessionLocation,
  existingWorktreeDirectory: string | null = null,
) => {
  const draft = {
    id: "draft-1",
    options: { ...DEFAULT_WORKSPACE_SESSION_DRAFT_OPTIONS, location, existingWorktreeDirectory },
  };
  return {
    tools: sessionWorkFolder({ kind: "draft", draft }, "/repo"),
    start: sessionDraftStartFolder(draft, "/repo"),
  };
};

describe("the work folder of a session draft", () => {
  test("Current checkout uses the checkout, and the session starts there", () => {
    expect(draftFolders("local_repo_root")).toEqual({
      tools: { kind: "available", directory: "/repo", checkout: "repository" },
      start: "/repo",
    });
  });

  test("New worktree uses the checkout until the session has its worktree", () => {
    expect(draftFolders("local_worktree")).toEqual({
      tools: { kind: "available", directory: "/repo", checkout: "repository" },
      start: null,
    });
  });

  test("Existing worktree uses the selected worktree, and asks for one without a selection", () => {
    expect(draftFolders("existing_worktree", "/worktrees/one")).toEqual({
      tools: { kind: "available", directory: "/worktrees/one", checkout: "worktree" },
      start: "/worktrees/one",
    });
    expect(draftFolders("existing_worktree")).toEqual({
      tools: { kind: "unavailable", reason: "Select a worktree for this session first." },
      start: null,
    });
  });
});
