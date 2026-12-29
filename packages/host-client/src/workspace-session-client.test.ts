import { expect, test } from "bun:test";
import type { HostCommandName, WorkspaceSession } from "@openducktor/contracts";
import { createHostClient } from "./index";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

const makeDraft = (): WorkspaceSession => ({
  id: "chat",
  runnerId: RUNNER_ID,
  runtimeKind: "codex",
  externalSessionId: null,
  executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
  roleSnapshot: null,
  selectedModel: null,
  generatedTitle: null,
  manualTitle: null,
  targetBranch: null,
  createdAt: 1000,
  updatedAt: 1000,
  archivedAt: null,
});

test("reads complete chat IDs through the typed host boundary", async () => {
  const calls: Array<{ command: HostCommandName; args: unknown }> = [];
  let malformed = false;
  const client = createHostClient(async (command, args, schema) => {
    calls.push({ command, args });
    return schema.parse(malformed ? ["draft", 42] : ["draft", "old-archived"]);
  });
  expect(await client.workspaceSessionIdsList("workspace")).toEqual(["draft", "old-archived"]);
  expect(calls).toEqual([
    {
      command: "workspace_session_ids_list",
      args: { workspaceId: "workspace" },
    },
  ]);
  malformed = true;
  await expect(client.workspaceSessionIdsList("workspace")).rejects.toThrow();
});

test("launches, starts, and saves draft models through separate host commands", async () => {
  const draft = makeDraft();
  const selectedModel = { runtimeKind: "codex" as const, providerId: "openai", modelId: "model" };
  const calls: Array<{ command: HostCommandName; args: unknown }> = [];
  const runtimeSession = {
    runnerId: RUNNER_ID,
    runtimeKind: "codex" as const,
    externalSessionId: "native",
    workingDirectory: "/repo",
    startedAt: "1970-01-01T00:00:01.000Z",
    status: "idle" as const,
  };
  const client = createHostClient(async (command, args, schema) => {
    calls.push({ command, args });
    if (command === "workspace_session_launch")
      return schema.parse({
        workspaceId: "workspace",
        status: "completed",
        sessionId: draft.id,
        record: { ...draft, externalSessionId: "native" },
        session: runtimeSession,
      });
    if (command === "workspace_session_start")
      return schema.parse({
        session: { ...draft, externalSessionId: "native" },
        runtimeSession,
      });
    if (command === "workspace_session_set_draft_model")
      return schema.parse({ ...draft, selectedModel, updatedAt: 1001 });
    throw new Error(`Unexpected command: ${command}`);
  });
  const launchInput = {
    runnerId: RUNNER_ID,
    workspaceId: "workspace",
    draftId: "draft-1",
    runtimeKind: "codex" as const,
    selectedModel: null,
    customAgentRoleId: null,
    location: "local_repo_root" as const,
    targetBranch: { remote: "origin", branch: "main" },
    parts: [{ kind: "text" as const, text: "hello" }],
  };
  const launched = await client.workspaceSessionLaunch(launchInput);
  expect(launched.record?.id).toBe("chat");
  const ref = { workspaceId: "workspace", sessionId: "chat" };
  const started = await client.workspaceSessionStart(ref);
  expect(started.session.externalSessionId).toBe("native");
  expect(started.runtimeSession).toMatchObject({
    externalSessionId: "native",
    startedAt: "1970-01-01T00:00:01.000Z",
    status: "idle",
  });
  expect(await client.workspaceSessionSetDraftModel({ ...ref, selectedModel })).toMatchObject({
    selectedModel,
    updatedAt: 1001,
  });
  expect(calls).toEqual([
    { command: "workspace_session_launch", args: launchInput },
    { command: "workspace_session_start", args: ref },
    { command: "workspace_session_set_draft_model", args: { ...ref, selectedModel } },
  ]);
});

test("rejects a malformed start response", async () => {
  const calls: HostCommandName[] = [];
  const client = createHostClient(async (command, _args, schema) => {
    calls.push(command);
    return schema.parse({ session: makeDraft() });
  });
  await expect(
    client.workspaceSessionStart({ workspaceId: "workspace", sessionId: "chat" }),
  ).rejects.toThrow();
  expect(calls).toEqual(["workspace_session_start"]);
});

test("reads archive impact and forwards explicit worktree removal through the host boundary", async () => {
  const calls: Array<{ command: HostCommandName; args: unknown }> = [];
  const preview = {
    branchName: "feature/chat",
    worktreeExists: true,
    hasUncommittedChanges: true,
    sharedWith: [{ workspaceId: "workspace", sessionId: "fork", title: "Chat (fork)" }],
    taskOwners: [{ workspaceId: "workspace", taskId: "task-1", title: "Build the feature" }],
  };
  const archived: WorkspaceSession = {
    id: "chat",
    runnerId: RUNNER_ID,
    runtimeKind: "codex",
    externalSessionId: "native",
    executionTarget: {
      kind: "local_worktree",
      workingDirectory: "/worktrees/chat",
      branchName: "feature/chat",
      worktreeState: "removed",
    },
    roleSnapshot: null,
    selectedModel: null,
    generatedTitle: null,
    manualTitle: null,
    targetBranch: null,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: 2,
  };
  const client = createHostClient(async (command, args, schema) => {
    calls.push({ command, args });
    return schema.parse(command === "workspace_session_archive_preview" ? preview : archived);
  });
  const ref = { workspaceId: "workspace", sessionId: "chat" };
  expect(await client.workspaceSessionArchivePreview(ref)).toEqual(preview);
  expect(
    await client.workspaceSessionArchive({ ...ref, confirmStop: true, removeWorktree: true }),
  ).toEqual(archived);
  expect(calls).toEqual([
    { command: "workspace_session_archive_preview", args: ref },
    {
      command: "workspace_session_archive",
      args: { ...ref, confirmStop: true, removeWorktree: true },
    },
  ]);
});

test("lists the registered worktrees that a new chat can use", async () => {
  const calls: Array<{ command: HostCommandName; args: unknown }> = [];
  const result = {
    worktrees: [
      { workingDirectory: "/worktrees/review", branchName: "feature/review" },
      { workingDirectory: "/worktrees/detached", branchName: null },
    ],
  };
  const client = createHostClient(async (command, args, schema) => {
    calls.push({ command, args });
    return schema.parse(result);
  });
  expect(
    await client.workspaceSessionWorktreesList({ workspaceId: "workspace", runnerId: RUNNER_ID }),
  ).toEqual(result);
  expect(calls).toEqual([
    {
      command: "workspace_session_worktrees_list",
      args: { runnerId: RUNNER_ID, workspaceId: "workspace" },
    },
  ]);
});

test("saves a chat target branch through its host command", async () => {
  const calls: Array<{ command: HostCommandName; args: unknown }> = [];
  const saved = { ...makeDraft(), targetBranch: { branch: "release" } };
  const client = createHostClient(async (command, args, schema) => {
    calls.push({ command, args });
    return schema.parse(saved);
  });
  const input = {
    workspaceId: "workspace",
    sessionId: "chat",
    targetBranch: { branch: "release" },
  };
  expect(await client.workspaceSessionSetTargetBranch(input)).toEqual(saved);
  expect(calls).toEqual([{ command: "workspace_session_set_target_branch", args: input }]);
});
