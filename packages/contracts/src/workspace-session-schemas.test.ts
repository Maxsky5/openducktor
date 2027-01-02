import { describe, expect, test } from "bun:test";
import {
  customAgentRoleInputSchema,
  isUnusedWorkspaceSession,
  SIDE_CHAT_TITLE,
  type WorkspaceSession,
  workspaceSessionExecutionTargetSchema,
  workspaceSessionReadDirectory,
  workspaceSessionSchema,
} from "./workspace-session-schemas";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

const session = () => ({
  id: "session-1",
  runnerId: RUNNER_ID,
  runtimeKind: "codex",
  externalSessionId: "runtime-session-1",
  executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
  roleSnapshot: null,
  selectedModel: null,
  generatedTitle: null,
  manualTitle: null,
  targetBranch: null,
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
});

describe("Workspace Session contracts", () => {
  test("requires an explicit saved target or null for a chat from before targets", () => {
    const { targetBranch: _, ...legacy } = session();
    expect(workspaceSessionSchema.safeParse(legacy).success).toBe(false);
    expect(
      workspaceSessionSchema.parse({
        ...session(),
        targetBranch: { remote: "origin", branch: "dev" },
      }).targetBranch,
    ).toEqual({ remote: "origin", branch: "dev" });
  });
  test("represents a persisted draft with an explicit null runtime identity", () => {
    expect(
      workspaceSessionSchema.parse({ ...session(), externalSessionId: null }).externalSessionId,
    ).toBeNull();
    expect(workspaceSessionSchema.safeParse({ ...session(), externalSessionId: "" }).success).toBe(
      false,
    );
  });
  test("only a No project session that did not start has no folder for its reads", () => {
    const folder = {
      executionTarget: {
        kind: "session_folder",
        workingDirectory: "/data/session-folders/one",
        folderState: "present",
      },
    } as const;
    expect(workspaceSessionReadDirectory({ ...folder, externalSessionId: null })).toBeNull();
    expect(workspaceSessionReadDirectory({ ...folder, externalSessionId: "native" })).toBe(
      "/data/session-folders/one",
    );
    const { executionTarget } = workspaceSessionSchema.parse(session());
    expect(workspaceSessionReadDirectory({ executionTarget, externalSessionId: null })).toBe(
      executionTarget.workingDirectory,
    );
  });
  test("accepts an untitled session without a Role or selected model", () => {
    expect(workspaceSessionSchema.parse(session())).toEqual(session());
  });

  test("rejects a model from another Runtime", () => {
    expect(
      workspaceSessionSchema.safeParse({
        ...session(),
        selectedModel: { runtimeKind: "opencode", providerId: "openai", modelId: "model" },
      }).success,
    ).toBe(false);
  });

  test("accepts an omitted model runtimeProfileId on a named profile session and rejects a conflicting one", () => {
    expect(
      workspaceSessionSchema.safeParse({
        ...session(),
        runtimeProfileId: "codex:work",
        selectedModel: { runtimeKind: "codex", providerId: "openai", modelId: "model" },
      }).success,
    ).toBe(true);
    expect(
      workspaceSessionSchema.safeParse({
        ...session(),
        runtimeProfileId: "codex:work",
        selectedModel: {
          runtimeKind: "codex",
          runtimeProfileId: "codex:personal",
          providerId: "openai",
          modelId: "model",
        },
      }).success,
    ).toBe(false);
  });

  test("keeps live and Task-owned fields outside the durable record", () => {
    for (const field of [
      "taskId",
      "repoPath",
      "runtimeId",
      "runtimeRoute",
      "messages",
      "pendingQuestions",
      "status",
    ]) {
      expect(
        workspaceSessionSchema.safeParse({ ...session(), [field]: "unexpected" }).success,
      ).toBe(false);
    }
  });

  test("accepts local absolute targets and rejects relative paths, branches, and remote kinds", () => {
    for (const workingDirectory of ["/repo", "C:\\repo", "\\\\server\\repo"]) {
      expect(
        workspaceSessionExecutionTargetSchema.safeParse({
          kind: "local_worktree",
          workingDirectory,
          branchName: "feature/chat",
          worktreeState: "present",
        }).success,
      ).toBe(true);
    }
    for (const target of [
      { kind: "local_worktree", workingDirectory: "relative" },
      { kind: "local_worktree", workingDirectory: "/repo", branch: "main" },
      { kind: "ssh", workingDirectory: "/repo" },
    ])
      expect(workspaceSessionExecutionTargetSchema.safeParse(target).success).toBe(false);
  });

  test("requires explicit branch and removal metadata for worktree records", () => {
    const target = {
      kind: "local_worktree",
      workingDirectory: "/repo/chat",
      branchName: "feature/chat",
      worktreeState: "removed",
    };
    expect(workspaceSessionExecutionTargetSchema.parse(target)).toEqual(target);
    expect(
      workspaceSessionExecutionTargetSchema.safeParse({
        kind: "local_worktree",
        workingDirectory: "/repo/chat",
      }).success,
    ).toBe(false);
    expect(
      workspaceSessionExecutionTargetSchema.safeParse({ ...target, branchName: "" }).success,
    ).toBe(false);
    expect(
      workspaceSessionExecutionTargetSchema.safeParse({ ...target, worktreeState: "unknown" })
        .success,
    ).toBe(false);
  });

  test("validates title lengths and integer timestamps without cross-field ordering rules", () => {
    expect(
      workspaceSessionSchema.safeParse({ ...session(), generatedTitle: "a".repeat(120) }).success,
    ).toBe(true);
    expect(
      workspaceSessionSchema.safeParse({ ...session(), generatedTitle: "a".repeat(121) }).success,
    ).toBe(false);
    expect(
      workspaceSessionSchema.safeParse({ ...session(), manualTitle: "a".repeat(121) }).success,
    ).toBe(true);
    expect(workspaceSessionSchema.safeParse({ ...session(), updatedAt: 1.5 }).success).toBe(false);
    expect(
      workspaceSessionSchema.safeParse({ ...session(), createdAt: 10, updatedAt: 1 }).success,
    ).toBe(true);
  });

  test("trims Role names without changing system prompt text", () => {
    expect(
      customAgentRoleInputSchema.parse({
        name: "  Reviewer  ",
        systemPrompt: "  Keep this prompt.\n",
      }),
    ).toEqual({ name: "Reviewer", systemPrompt: "  Keep this prompt.\n" });
    expect(
      customAgentRoleInputSchema.safeParse({ name: " ", systemPrompt: "prompt" }).success,
    ).toBe(false);
  });

  test("a started session is unused until it takes a message", () => {
    const isUnused = (change: Partial<WorkspaceSession>) =>
      isUnusedWorkspaceSession(workspaceSessionSchema.parse({ ...session(), ...change }));
    expect(isUnused({})).toBe(true);
    expect(isUnused({ updatedAt: 2 })).toBe(false);
    expect(isUnused({ externalSessionId: null })).toBe(false);
    // These sessions can hold the messages of another conversation.
    expect(isUnused({ manualTitle: "Notes (fork)" })).toBe(false);
    expect(isUnused({ generatedTitle: SIDE_CHAT_TITLE })).toBe(false);
  });
});
