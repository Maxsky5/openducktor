import { describe, expect, test } from "bun:test";
const RUNNER_ID = "00000000-0000-4000-8000-000000000001";
const workspace = { workspaceId: "workspace-1" };
const checkout = { runnerId: RUNNER_ID, workspaceId: "workspace-1" };
import {
  workspaceProviderSetupSetSchema,
  workspaceProviderSetupCommitSchema,
  type HostCommandArgs,
  type HostCommandName,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type RepoStoreHealth,
} from "@openducktor/contracts";
import type { HostClient as HostClientType } from "./index";
import { createHostClient } from "./index";
import type { InvokeFn } from "./invoke-utils";
import type { JSONType } from "zod";

type InvokeCall = {
  command: HostCommandName;
  args: HostCommandArgs;
};

/** The parsed result of a host client method. */
type ClientResult<Method extends keyof HostClientType> = Awaited<
  ReturnType<HostClientType[Method]>
>;

/**
 * A host reply before the client parses it: a valid result of any client method, or other JSON,
 * because tests also send malformed replies.
 */
type HostWirePayload = ClientResult<keyof HostClientType> | JSONType | undefined;

const makeTaskCardPayload = () => ({
  pendingRunnerId: null,
  runnerId: null,
  workflow: { id: "openducktor-spec-plan-build", revision: 2 },
  workflowSteps: [],
  id: "task-1",
  title: "Task",
  description: "",
  status: "open",
  priority: 2,
  issueType: "task",
  labels: [],
  availableActions: [],
  artifactSummary: {
    spec: { present: false },
    plan: { present: false },
    qaReport: { present: false },
  },
  agentWorkflows: {
    spec: { required: false, canSkip: true, available: true, completed: false },
    planner: { required: false, canSkip: true, available: true, completed: false },
    build: { required: true, canSkip: false, available: true, completed: false },
    qa: { required: false, canSkip: true, available: false, completed: false },
  },
  updatedAt: "2026-02-17T12:00:00Z",
  createdAt: "2026-02-17T12:00:00Z",
});

const makeTaskMetadataPayload = (specMarkdown = "Spec Body") => ({
  artifacts: {
    spec: { markdown: specMarkdown, updatedAt: "2026-02-20T09:00:00Z" },
    plan: { markdown: "Plan Body", updatedAt: "2026-02-20T09:05:00Z" },
    qaReport: {
      markdown: "QA Body",
      verdict: "approved",
      updatedAt: "2026-02-20T09:10:00Z",
      revision: 2,
    },
  },
  agentSessions: [
    {
      runnerId: RUNNER_ID,
      externalSessionId: "external-1",
      role: "build",
      startedAt: "2026-02-18T17:20:00Z",
      runtimeKind: "opencode",
      workingDirectory: "/repo",
      selectedModel: null,
    },
  ],
});

const makeRepoStoreHealthPayload = (overrides: Partial<RepoStoreHealth> = {}) => ({
  category: "healthy",
  status: "ready",
  isReady: true,
  detail: "The host database is ready.",
  databasePath: "/config/task-stores/workspace-1/database.sqlite",
  ...overrides,
});

const createClient = (
  resolver: (
    command: HostCommandName,
    args?: Exclude<HostCommandArgs, undefined>,
  ) => HostWirePayload | PromiseLike<HostWirePayload>,
) => {
  const calls: InvokeCall[] = [];
  const invoke: InvokeFn = async (command, args, resultSchema) => {
    calls.push({ command, args });
    return resultSchema.parse(await resolver(command, args));
  };
  const client: HostClientType = createHostClient(invoke);
  return { client, calls };
};

const saveCursor = { epoch: "11111111-1111-4111-8111-111111111111", sequence: 7 };

describe("HostClient", () => {
  test("validates side chat title changes before sending them to the host", async () => {
    const { client, calls } = createClient(() => null);
    const ref = { ...workspace, id: "child" };
    const rename = { ...ref, action: "rename" } as const;
    await expect(client.sideChatUpdateTitle({ ...rename, title: " " })).rejects.toThrow();
    expect(await client.sideChatUpdateTitle({ ...rename, title: " New name " })).toBeUndefined();
    await client.sideChatUpdateTitle({ ...ref, action: "regenerate" });
    expect(calls).toEqual([
      { command: "side_chat_update_title", args: { ...rename, title: "New name" } },
      { command: "side_chat_update_title", args: { ...ref, action: "regenerate" } },
    ]);
  });

  test("lists clone repositories of GitHub or one GitLab account", async () => {
    const entries = [{ name: "group/api", url: "https://gitlab.com/group/api.git" }];
    const { client, calls } = createClient(() => entries);
    const github = { provider: "github" } as const;
    const gitlab = {
      provider: "gitlab",
      accountId: "4b0b1d5a-1c49-4f43-9f7b-5f1d2d4f0c11",
    } as const;
    expect(await client.listCloneRepositories(github)).toEqual(entries);
    expect(await client.listCloneRepositories(gitlab)).toEqual(entries);
    await expect(client.listCloneRepositories({ ...gitlab, accountId: "alice" })).rejects.toThrow();
    expect(calls).toEqual([
      { command: "workspace_clone_repositories_list", args: github },
      { command: "workspace_clone_repositories_list", args: gitlab },
    ]);
  });

  test("opens an Azure DevOps organization connection only with approval", async () => {
    const ref = { connectionId: "4b0b1d5a-1c49-4f43-9f7b-5f1d2d4f0c11" };
    const result = { ...ref, organization: "contoso", state: { status: "disconnected" } };
    const { client, calls } = createClient((command) =>
      command === "azure_organization_connection_discard" ? null : result,
    );
    const input = {
      organization: "contoso",
      approved: true,
      source: { kind: "workspace", workspaceId: "repo" },
    } as const;
    expect(await client.azureOrganizationConnectionOpen(input)).toMatchObject(ref);
    expect(await client.azureOrganizationConnectionGet(ref)).toMatchObject(ref);
    await client.azureOrganizationConnectionDiscard(ref);
    for (const invalid of [
      { ...input, approved: false },
      { ...input, organization: "https://dev.azure.com/contoso" },
    ])
      expect(() =>
        client.azureOrganizationConnectionOpen(
          // @ts-expect-error The schema must reject a caller that skips the approval.
          invalid,
        ),
      ).toThrow();
    expect(calls).toEqual([
      { command: "azure_organization_connection_open", args: input },
      { command: "azure_organization_connection_get", args: ref },
      { command: "azure_organization_connection_discard", args: ref },
    ]);
  });

  test("sends snooze commands with their conversation and reads the snooze list", async () => {
    const chat = { ...workspace, kind: "workspace_session", sessionId: "chat" } as const;
    const snooze = { chat, snoozedAt: 1, wakeAt: null };
    const { client, calls } = createClient((command) =>
      command === "session_snoozes_list" ? [snooze] : null,
    );
    await expect(client.sessionSnoozeSet({ chat, wakeAt: -1 })).rejects.toThrow();
    expect(await client.sessionSnoozeSet({ chat, wakeAt: 5 })).toBeUndefined();
    expect(await client.sessionSnoozeWake({ chat })).toBeUndefined();
    expect(await client.sessionSnoozesList(workspace)).toEqual([snooze]);
    expect(calls).toEqual([
      { command: "session_snooze_set", args: { chat, wakeAt: 5 } },
      { command: "session_snooze_wake", args: { chat } },
      { command: "session_snoozes_list", args: workspace },
    ]);
  });

  test.each(["set", "cancel_sign_in", "pat", "commit"] as const)(
    "projects session-derived %s requests to the strict host contract",
    async (action) => {
      const session = {
        setupId: crypto.randomUUID(),
        revision: 2,
        runnerId: RUNNER_ID,
        repoPath: "/new-repo",
      };
      const attemptId = crypto.randomUUID();
      const model = { runtimeKind: "opencode" as const, providerId: "provider", modelId: "model" };
      const details = {
        workspaceId: "new-repo",
        workspaceName: "New repo",
        abbreviation: "NR",
        tileColor: "#ef4444",
        defaultTargetBranch: { remote: "origin", branch: "develop" },
        defaultModel: model,
        agentDefaults: { build: model },
      };
      const { client, calls } = createClient((command, args) => {
        switch (command) {
          case "workspace_provider_setup_set":
            expect(workspaceProviderSetupSetSchema.parse(args).selection).toEqual({ kind: "none" });
            return session;
          case "workspace_provider_setup_cancel_sign_in":
            expect(args).toEqual({ setupId: session.setupId, revision: 2, attemptId });
            return undefined;
          case "workspace_provider_setup_pat":
            expect(args).toEqual({ setupId: session.setupId, revision: 2, pat: "token" });
            return { status: "connected", account: "user" };
          case "workspace_provider_setup_commit":
            expect(workspaceProviderSetupCommitSchema.parse(args)).toMatchObject(details);
            return {
              workspace: null,
              registrationSaved: false,
              settingsSaved: false,
              credentialsSaved: false,
              phase: "validate",
              error: null,
            };
          default:
            throw new Error(`Unexpected command ${command}`);
        }
      });
      switch (action) {
        case "set":
          await client.workspaceProviderSetupSet({ ...session, selection: { kind: "none" } });
          break;
        case "cancel_sign_in":
          await client.workspaceProviderSetupCancelSignIn({ ...session, attemptId });
          break;
        case "pat":
          await client.workspaceProviderSetupPat({ ...session, pat: "token" });
          break;
        case "commit":
          await client.workspaceProviderSetupCommit({
            ...session,
            ...details,
          });
      }
      expect(calls[0]?.args).not.toHaveProperty("repoPath");
    },
  );
  test("projects a full setup session to the strict read reference contract", async () => {
    const session = {
      setupId: crypto.randomUUID(),
      revision: 2,
      runnerId: RUNNER_ID,
      repoPath: "/new-repo",
    };
    const { client, calls } = createClient((command) => {
      if (command === "workspace_provider_setup_detect")
        return { outcome: "none", candidates: [], gitlabOrigin: null };
      if (command === "workspace_provider_setup_status") return { health: null, connection: null };
      throw new Error(`Unexpected command ${command}`);
    });
    await client.workspaceProviderSetupDetect(session);
    await client.workspaceProviderSetupStatus(session);
    expect(calls).toEqual([
      {
        command: "workspace_provider_setup_detect",
        args: { setupId: session.setupId, revision: session.revision },
      },
      {
        command: "workspace_provider_setup_status",
        args: { setupId: session.setupId, revision: session.revision },
      },
    ]);
  });
  test("workflowArtifactSave forwards a spec save to the host command", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "workflow_artifact_save") {
        return { updatedAt: "2026-02-20T10:00:00Z", cursor: saveCursor };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const input = {
      workspaceId: "workspace-1",
      taskId: "task-1",
      code: "spec",
      markdown: "# Spec",
      submit: true,
    };
    const output = await client.workflowArtifactSave(input);

    expect(output.updatedAt).toBe("2026-02-20T10:00:00Z");
    expect(output.cursor).toEqual(saveCursor);
    expect(calls).toEqual([{ command: "workflow_artifact_save", args: input }]);
  });

  test("uses host-owned retention for task lists", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "tasks_list") {
        return [];
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const selectedWorkspace = { ...workspace, workspaceName: "Selected" };
    await expect(client.tasksList(selectedWorkspace)).resolves.toEqual([]);
    expect(calls).toEqual([{ command: "tasks_list", args: { workspaceId: "workspace-1" } }]);
  });

  test("reads all task cards through the command without Kanban retention", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "tasks_list_all") return [];
      throw new Error(`Unexpected command: ${command}`);
    });
    expect(await client.tasksListAll(workspace)).toEqual([]);
    expect(calls).toEqual([{ command: "tasks_list_all", args: { workspaceId: "workspace-1" } }]);
  });

  test("lists the IDs of all tasks of a repository", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "task_ids_list") {
        return ["task-1", "task-2"];
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(client.taskIdsList(workspace)).resolves.toEqual(["task-1", "task-2"]);
    expect(calls).toEqual([{ command: "task_ids_list", args: { workspaceId: "workspace-1" } }]);
  });

  test("reads held Autopilot outcomes and claims one first-message recovery", async () => {
    const outcome: ClientResult<"autopilotStateRead">["outcomes"][number] = {
      outcomeId: "outcome-1",
      workflowId: "openducktor-spec-plan-build",
      workspaceId: "alpha",
      task: { id: "task-1", title: "Task" },
      eventId: "taskProgressedToAiReview",
      actionId: "startQa",
      actionLabel: "Start QA",
      occurredAt: "2026-10-10T00:00:00.000Z",
      kind: "skipped",
      reason: "The task moved on.",
    };
    const { client, calls } = createClient((command) => {
      if (command === "autopilot_state_read") return { outcomes: [outcome], failure: null };
      if (command === "autopilot_recovery_claim") return { claimed: true };
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(client.autopilotStateRead({ workspaceId: "alpha" })).resolves.toEqual({
      outcomes: [outcome],
      failure: null,
    });
    await expect(
      client.autopilotRecoveryClaim({ workspaceId: "alpha", outcomeId: "outcome-1" }),
    ).resolves.toEqual({ claimed: true });
    expect(calls).toEqual([
      { command: "autopilot_state_read", args: { workspaceId: "alpha" } },
      {
        command: "autopilot_recovery_claim",
        args: { workspaceId: "alpha", outcomeId: "outcome-1" },
      },
    ]);
  });

  test("rejects a task ID list that is not a list of strings", async () => {
    const { client } = createClient(() => [{ id: "task-1" }]);

    await expect(client.taskIdsList(workspace)).rejects.toThrow();
  });

  test("parses filesystem directory listings from the host", async () => {
    const { client, calls } = createClient((command, args) => {
      if (command === "filesystem_list_directory") {
        expect(args).toEqual({ runnerId: RUNNER_ID, path: "/Users/dev" });
        return {
          currentPath: "/Users/dev",
          currentPathIsGitRepo: false,
          parentPath: "/Users",
          homePath: "/Users/dev",
          entries: [
            {
              name: "repo-one",
              path: "/Users/dev/repo-one",
              isDirectory: true,
              isGitRepo: true,
            },
          ],
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const listing = await client.filesystemListDirectory({
      runnerId: RUNNER_ID,
      path: "/Users/dev",
    });

    expect(calls).toEqual([
      {
        command: "filesystem_list_directory",
        args: { runnerId: RUNNER_ID, path: "/Users/dev" },
      },
    ]);
    expect(listing.currentPathIsGitRepo).toBe(false);
    expect(listing.entries[0]?.isGitRepo).toBe(true);
  });

  test("routes the versioned file refresh and rejects malformed responses without another command", async () => {
    const { client, calls } = createClient((command) => {
      if (command !== "filesystem_refresh_tree") throw new Error(`Unexpected command: ${command}`);
      return { kind: "reset_required", reason: "missing_view" };
    });
    const input = {
      runnerId: RUNNER_ID,
      rootPath: " /repo ",
      mode: "incremental" as const,
      base: { viewId: "view", revision: 1 },
      refreshId: "refresh",
    };
    expect(await client.filesystemRefreshTree(input)).toEqual({
      kind: "reset_required",
      reason: "missing_view",
    });
    expect(calls).toEqual([{ command: "filesystem_refresh_tree", args: input }]);
    const malformed = createClient(() => ({ kind: "patch", upserts: [] }));
    await expect(malformed.client.filesystemRefreshTree(input)).rejects.toThrow();
    expect(malformed.calls).toHaveLength(1);
  });

  test("normalizes entries and rejects malformed entries in a full file tree reply", async () => {
    const rootPath = "/repo";
    const entry = {
      path: "file.txt",
      kind: "file" as const,
      size: 4,
      mtimeMs: null,
      gitStatus: null,
    };
    const snapshot = {
      kind: "snapshot",
      rootPath,
      context: {
        rootPath,
        gitDirectory: "/repo/.git",
        branch: "main",
        head: "head",
        targetBranch: null,
        targetRevision: null,
        indexVersion: null,
        sparsePolicy: "",
      },
      cursor: { viewId: "view", revision: 1 },
      entries: [entry],
    } satisfies ClientResult<"filesystemRefreshTree">;
    const input = { runnerId: RUNNER_ID, rootPath, mode: "full", refreshId: "refresh" } as const;
    const valid = createClient(() => ({ ...snapshot, entries: [{ ...entry, extra: true }] }));
    expect(await valid.client.filesystemRefreshTree(input)).toEqual(snapshot);
    const invalid = createClient(() => ({ ...snapshot, entries: [{ ...entry, size: -1 }] }));
    await expect(invalid.client.filesystemRefreshTree(input)).rejects.toThrow();
  });

  test("writes text files through the shared host command and parses the result", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "filesystem_write_text_file") {
        return {
          kind: "text",
          rootPath: "/repo",
          relativePath: "file.txt",
          contents: "saved",
          size: 5,
          mtimeMs: 2,
          revision: "revision-2",
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const result = await client.filesystemWriteTextFile({
      runnerId: RUNNER_ID,
      rootPath: "/repo",
      relativePath: "file.txt",
      contents: "saved",
      revision: "revision-1",
    });

    expect(calls).toEqual([
      {
        command: "filesystem_write_text_file",
        args: {
          runnerId: RUNNER_ID,
          rootPath: "/repo",
          relativePath: "file.txt",
          contents: "saved",
          revision: "revision-1",
        },
      },
    ]);
    expect(result.revision).toBe("revision-2");
  });

  test("parses structured repo store diagnostics from taskStoreCheck", async () => {
    const { client } = createClient((command) => {
      if (command === "task_store_check") {
        return {
          taskStoreOk: false,
          taskStorePath: "/config/task-stores/workspace-1/database.sqlite",
          taskStoreError: "SQLite task store database is unavailable",
          repoStoreHealth: makeRepoStoreHealthPayload({
            category: "database_unavailable",
            status: "blocking",
            isReady: false,
            detail: "SQLite task store database is unavailable",
          }),
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const output = await client.taskStoreCheck(workspace);

    expect(output.repoStoreHealth?.category).toBe("database_unavailable");
    expect(output.repoStoreHealth?.status).toBe("blocking");
    expect(output.repoStoreHealth?.databasePath).toBe(
      "/config/task-stores/workspace-1/database.sqlite",
    );
  });

  test("tasksList preserves task target branch validation errors", async () => {
    const { client } = createClient((command) => {
      if (command === "tasks_list") {
        return [
          {
            ...makeTaskCardPayload(),
            targetBranchError:
              "Invalid openducktor.targetBranch metadata: missing field `branch`. Fix the saved task metadata or choose a valid target branch again.",
          },
        ];
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const tasks = await client.tasksList(workspace);

    expect(tasks[0]?.targetBranch).toBeUndefined();
    expect(tasks[0]?.targetBranchError).toContain("Invalid openducktor.targetBranch metadata");
  });

  test("uses the normalized live-session command surface", async () => {
    const session = {
      ref: {
        ...checkout,
        runtimeKind: "codex" as const,
        workingDirectory: "/repo/worktree",
        externalSessionId: "session-1",
      },
      repositoryScope: { kind: "repository" as const, workspaceId: "workspace-1" },
      activity: "idle" as const,
      title: "Build session",
      startedAt: "2026-07-16T10:00:00.000Z",
      pendingApprovals: [],
      pendingQuestions: [],
      contextUsage: null,
    };
    const snapshot: ClientResult<"agentSessionLiveAttach"> = {
      type: "snapshot",
      messageQueues: [],
      ...checkout,
      sessions: [session],
      sequence: 4,
    };
    const { client, calls } = createClient((command) => {
      if (command === "agent_session_live_attach") {
        return snapshot;
      }
      if (command === "agent_session_live_refresh") {
        return undefined;
      }
      if (command === "agent_session_live_list") {
        return [session];
      }
      if (command === "agent_session_live_read") {
        return { type: "live", session };
      }
      if (command === "agent_session_live_load_diff") {
        return [
          {
            file: "src/app.ts",
            type: "modified",
            additions: 1,
            deletions: 1,
            diff: "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-old\n+new\n",
          },
        ];
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(client.agentSessionLiveAttach(checkout)).resolves.toEqual(snapshot);
    await client.agentSessionLiveRefresh(checkout);
    await expect(client.agentSessionLiveList(checkout)).resolves.toEqual([session]);
    await expect(client.agentSessionLiveRead(session.ref)).resolves.toEqual({
      type: "live",
      session,
    });
    await expect(
      client.agentSessionLiveLoadDiff({ ...session.ref, runtimeHistoryAnchor: "turn-1" }),
    ).resolves.toEqual([expect.objectContaining({ file: "src/app.ts" })]);
    expect(calls).toEqual([
      { command: "agent_session_live_attach", args: checkout },
      {
        command: "agent_session_live_refresh",
        args: checkout,
      },
      { command: "agent_session_live_list", args: checkout },
      { command: "agent_session_live_read", args: session.ref },
      {
        command: "agent_session_live_load_diff",
        args: { ...session.ref, runtimeHistoryAnchor: "turn-1" },
      },
    ]);
  });

  test("uses strict normalized session-control commands", async () => {
    const summary = {
      runnerId: RUNNER_ID,
      externalSessionId: "session-1",
      runtimeKind: "opencode" as const,
      workingDirectory: "/repo/worktree",
      title: "Build session",
      startedAt: "2026-07-16T10:00:00.000Z",
      status: "idle" as const,
    };
    const { client, calls } = createClient((command) => {
      if (
        command === "agent_session_control_start" ||
        command === "agent_session_workflow_start" ||
        command === "agent_session_control_resume" ||
        command === "agent_session_control_fork"
      ) {
        return summary;
      }
      if (
        command === "agent_session_control_stop" ||
        command === "agent_session_background_task_stop" ||
        command === "agent_session_goal_control" ||
        command === "agent_session_usage_limit_auto_resume_cancel"
      ) {
        return undefined;
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(
      client.agentSessionWorkflowStart({
        ...checkout,
        runtimeKind: "opencode",
        sessionScope: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "build",
        },
        systemPrompt: "Build the feature",
        model: { providerId: "openai", modelId: "gpt-5" },
      }),
    ).resolves.toEqual(summary);
    await expect(
      client.agentSessionControlStart({
        ...checkout,
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktree",
        sessionScope: { kind: "repository", workspaceId: "workspace-1" },
        systemPrompt: "Build the feature",
      }),
    ).resolves.toEqual(summary);
    await expect(
      client.agentSessionControlResume({
        ...checkout,
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktree",
        externalSessionId: "session-1",
        sessionScope: { kind: "repository", workspaceId: "workspace-1" },
        resumeMode: "reattach",
      }),
    ).resolves.toEqual(summary);
    await expect(
      client.agentSessionControlFork({
        ...checkout,
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktree",
        parentExternalSessionId: "session-1",
        sessionScope: { kind: "repository", workspaceId: "workspace-1" },
        systemPrompt: "Fork the session",
      }),
    ).resolves.toEqual(summary);
    await client.agentSessionControlStop({
      ...checkout,
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
    });
    await client.agentSessionBackgroundTaskStop({
      ...checkout,
      runtimeKind: "claude",
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
      taskId: "task-a",
    });
    await client.agentSessionGoalControl({
      ...checkout,
      runtimeKind: "codex",
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
      sessionScope: { kind: "repository", workspaceId: "workspace-1" },
      action: "pause",
    });
    await client.agentSessionUsageLimitAutoResumeCancel({
      ...checkout,
      runtimeKind: "claude",
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
      sessionScope: { kind: "repository", workspaceId: "workspace-1" },
      stopId: "msg-limit",
    });

    expect(calls).toEqual([
      {
        command: "agent_session_workflow_start",
        args: {
          ...checkout,
          runtimeKind: "opencode",
          sessionScope: {
            kind: "workflow",
            workspaceId: "workspace-1",
            taskId: "task-1",
            role: "build",
          },
          systemPrompt: "Build the feature",
          model: { providerId: "openai", modelId: "gpt-5" },
        },
      },
      {
        command: "agent_session_control_start",
        args: {
          ...checkout,
          runtimeKind: "opencode",
          workingDirectory: "/repo/worktree",
          sessionScope: { kind: "repository", workspaceId: "workspace-1" },
          systemPrompt: "Build the feature",
        },
      },
      {
        command: "agent_session_control_resume",
        args: {
          ...checkout,
          runtimeKind: "opencode",
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
          sessionScope: { kind: "repository", workspaceId: "workspace-1" },
          resumeMode: "reattach",
        },
      },
      {
        command: "agent_session_control_fork",
        args: {
          ...checkout,
          runtimeKind: "opencode",
          workingDirectory: "/repo/worktree",
          parentExternalSessionId: "session-1",
          sessionScope: { kind: "repository", workspaceId: "workspace-1" },
          systemPrompt: "Fork the session",
        },
      },
      {
        command: "agent_session_control_stop",
        args: {
          ...checkout,
          runtimeKind: "opencode",
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
        },
      },
      {
        command: "agent_session_background_task_stop",
        args: {
          ...checkout,
          runtimeKind: "claude",
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
          taskId: "task-a",
        },
      },
      {
        command: "agent_session_goal_control",
        args: {
          ...checkout,
          runtimeKind: "codex",
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
          sessionScope: { kind: "repository", workspaceId: "workspace-1" },
          action: "pause",
        },
      },
      {
        command: "agent_session_usage_limit_auto_resume_cancel",
        args: {
          ...checkout,
          runtimeKind: "claude",
          workingDirectory: "/repo/worktree",
          externalSessionId: "session-1",
          sessionScope: { kind: "repository", workspaceId: "workspace-1" },
          stopId: "msg-limit",
        },
      },
    ]);
  });

  test("systemListOpenInTools uses the dedicated discovery IPC route", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "system_list_open_in_tools") {
        return [
          { toolId: "finder", iconDataUrl: null },
          { toolId: "ghostty", iconDataUrl: "data:image/png;base64,ghostty" },
          { toolId: "zed", iconDataUrl: "data:image/png;base64,zed" },
        ];
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const tools = await client.systemListOpenInTools(RUNNER_ID, true);

    expect(tools).toEqual([
      { toolId: "finder", iconDataUrl: null },
      { toolId: "ghostty", iconDataUrl: "data:image/png;base64,ghostty" },
      { toolId: "zed", iconDataUrl: "data:image/png;base64,zed" },
    ]);
    expect(calls).toEqual([
      {
        command: "system_list_open_in_tools",
        args: { runnerId: RUNNER_ID, forceRefresh: true },
      },
    ]);
  });

  test("systemGetPlatform uses the dedicated platform IPC route", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "system_get_platform") {
        return "linux";
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(client.systemGetPlatform(RUNNER_ID)).resolves.toBe("linux");

    expect(calls).toEqual([
      {
        command: "system_get_platform",
        args: { runnerId: RUNNER_ID },
      },
    ]);
  });

  test("systemGetPlatform rejects unsupported platform payloads", async () => {
    const { client } = createClient((command) => {
      if (command === "system_get_platform") {
        return "freebsd";
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(client.systemGetPlatform(RUNNER_ID)).rejects.toThrow();
  });

  test("systemOpenDirectoryInTool uses the dedicated launch IPC route", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "system_open_directory_in_tool") {
        return { ok: true };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await client.systemOpenDirectoryInTool(RUNNER_ID, "/tmp/worktrees/task 1", "ghostty");

    expect(calls).toEqual([
      {
        command: "system_open_directory_in_tool",
        args: {
          runnerId: RUNNER_ID,
          directoryPath: "/tmp/worktrees/task 1",
          toolId: "ghostty",
        },
      },
    ]);
  });

  test("runner commands send the runner ID at the top level", async () => {
    const { client, calls } = createClient((command) => {
      switch (command) {
        case "workspace_resolve_path":
          return { kind: "new" };
        case "browser_tab_close":
        case "agent_session_release_generated_image_batch":
          return undefined;
        default:
          throw new Error(`Unexpected command: ${command}`);
      }
    });
    const ref = {
      ...checkout,
      runtimeKind: "codex" as const,
      workingDirectory: "/repo",
      externalSessionId: "thread",
    };
    const batchId = "11111111-1111-4111-8111-111111111111";

    await client.workspaceResolvePath({ runnerId: RUNNER_ID, repoPath: "/repo" });
    await client.browserTabClose({
      runnerId: RUNNER_ID,
      tabId: "22222222-2222-4222-8222-222222222222",
    });
    await client.agentSessionReleaseGeneratedImageBatch({ ref, batchId });

    expect(calls).toEqual([
      { command: "workspace_resolve_path", args: { runnerId: RUNNER_ID, repoPath: "/repo" } },
      {
        command: "browser_tab_close",
        args: { runnerId: RUNNER_ID, tabId: "22222222-2222-4222-8222-222222222222" },
      },
      {
        command: "agent_session_release_generated_image_batch",
        args: { runnerId: RUNNER_ID, ref, batchId },
      },
    ]);
  });

  test("taskUpdate forwards task target branches through IPC", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "task_update") {
        return {
          ...makeTaskCardPayload(),
          targetBranch: {
            remote: "origin",
            branch: "release/2026.04",
          },
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const task = await client.taskUpdate(workspace, "task-1", {
      targetBranch: {
        remote: "origin",
        branch: "release/2026.04",
      },
    });

    expect(task.targetBranch).toEqual({
      remote: "origin",
      branch: "release/2026.04",
    });
    expect(calls).toContainEqual({
      command: "task_update",
      args: {
        workspaceId: "workspace-1",
        taskId: "task-1",
        patch: {
          targetBranch: {
            remote: "origin",
            branch: "release/2026.04",
          },
        },
      },
    });
  });

  test("keeps task description asset intent outside durable task DTOs", async () => {
    const assetId = "550e8400-e29b-41d4-a716-446655440000";
    const { client, calls } = createClient((command) => {
      if (command === "task_create" || command === "task_update") {
        return makeTaskCardPayload();
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await client.taskCreate(
      workspace,
      {
        title: "Task",
        issueType: "task",
        priority: 2,
        description: `![x](odt-asset:${assetId})`,
      },
      { stagedAssetIds: [assetId] },
    );
    await client.taskUpdate(
      workspace,
      "task-1",
      { description: `![x](odt-asset:${assetId})` },
      { stagedAssetIds: [assetId] },
    );

    expect(calls.slice(-2)).toEqual([
      {
        command: "task_create",
        args: {
          workspaceId: "workspace-1",
          input: {
            title: "Task",
            issueType: "task",
            priority: 2,
            description: `![x](odt-asset:${assetId})`,
          },
          descriptionAssets: { stagedAssetIds: [assetId] },
        },
      },
      {
        command: "task_update",
        args: {
          workspaceId: "workspace-1",
          taskId: "task-1",
          patch: { description: `![x](odt-asset:${assetId})` },
          descriptionAssets: { stagedAssetIds: [assetId] },
        },
      },
    ]);
  });

  test("creates a task when optional fields are undefined", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "task_create") {
        return makeTaskCardPayload();
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await client.taskCreate(workspace, {
      title: "Add GitHub login",
      issueType: "feature",
      description: undefined,
      labels: undefined,
      priority: 2,
    });

    expect(calls.at(-1)).toEqual({
      command: "task_create",
      args: {
        workspaceId: "workspace-1",
        input: {
          title: "Add GitHub login",
          issueType: "feature",
          description: undefined,
          labels: undefined,
          priority: 2,
        },
      },
    });
  });

  test("stages and discards task description assets through host-private commands", async () => {
    const assetId = "550e8400-e29b-41d4-a716-446655440000";
    const workspaceId = "9f66372b-e956-47f4-af2f-77e0df2ad4e1";
    const { client, calls } = createClient((command) => {
      if (command === "task_asset_stage") {
        return {
          assetId,
          scope: "description",
          originalName: "diagram.png",
          verifiedMediaType: "image/png",
          byteSize: 3,
        };
      }
      if (command === "task_asset_discard_staged") {
        return undefined;
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await client.taskAssetStage({
      workspaceId,
      scope: "description",
      originalName: "diagram.png",
      declaredMediaType: "image/png",
      bytesBase64: "YWJj",
    });
    await client.taskAssetDiscardStaged({ workspaceId, assetIds: [assetId] });

    expect(calls.slice(-2)).toEqual([
      {
        command: "task_asset_stage",
        args: {
          workspaceId,
          scope: "description",
          originalName: "diagram.png",
          declaredMediaType: "image/png",
          bytesBase64: "YWJj",
        },
      },
      {
        command: "task_asset_discard_staged",
        args: { workspaceId, assetIds: [assetId] },
      },
    ]);
  });

  test.each([{ updatedAt: 123 }, {}, { updatedAt: null }, { updatedAt: "" }])(
    "workflowArtifactSave rejects a malformed updatedAt payload %j",
    async (payload) => {
      const { client } = createClient((command) => {
        if (command === "workflow_artifact_save") return { ...payload, cursor: saveCursor };
        throw new Error(`Unexpected command: ${command}`);
      });

      await expect(
        client.workflowArtifactSave({
          workspaceId: "workspace-1",
          taskId: "task-1",
          code: "spec",
          markdown: "# Spec",
          submit: false,
        }),
      ).rejects.toThrow();
    },
  );

  test("workflowArtifactSave preserves host error details for invalid command payloads", async () => {
    const { client } = createClient((command) => {
      if (command === "workflow_artifact_save") {
        throw new Error("invalid args: markdown is required");
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(
      client.workflowArtifactSave({
        workspaceId: "workspace-1",
        taskId: "task-1",
        code: "plan",
        markdown: "## Plan",
        submit: true,
      }),
    ).rejects.toThrow("invalid args: markdown is required");
  });

  test("PATH and Git checks use separate IPC commands", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "path_check") return { ok: true, error: null };
      if (command === "git_check")
        return { ok: true, executablePath: "/bin/git", version: "git version 2.45.0", error: null };
      throw new Error(`Unexpected command: ${command}`);
    });
    await expect(client.pathCheck(RUNNER_ID)).resolves.toEqual({ ok: true, error: null });
    await client.pathCheck(RUNNER_ID, true);
    await expect(client.gitCheck(RUNNER_ID)).resolves.toEqual({
      ok: true,
      executablePath: "/bin/git",
      version: "git version 2.45.0",
      error: null,
    });
    expect(calls).toEqual([
      { command: "path_check", args: { runnerId: RUNNER_ID, force: false } },
      { command: "path_check", args: { runnerId: RUNNER_ID, force: true } },
      { command: "git_check", args: { runnerId: RUNNER_ID } },
    ]);
  });

  test("runtimeExecutablesCheck validates exact paths through its host command", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "runtime_executables_check") {
        return {
          runtimes: [
            {
              kind: "opencode",
              path: "/opt/opencode",
              ok: true,
              version: "1.0.0",
              error: null,
            },
          ],
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const result = await client.runtimeExecutablesCheck({
      runnerId: RUNNER_ID,
      mode: "validate",
      paths: { opencode: "/opt/opencode", codex: "", claude: "" },
    });

    expect(result.runtimes[0]?.path).toBe("/opt/opencode");
    expect(calls).toEqual([
      {
        command: "runtime_executables_check",
        args: {
          runnerId: RUNNER_ID,
          mode: "validate",
          paths: { opencode: "/opt/opencode", codex: "", claude: "" },
        },
      },
    ]);
  });

  test("workspaceGetSettingsSnapshot uses snapshot IPC route", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "workspace_get_settings_snapshot") {
        return {
          system: { preferredOpenInToolId: "zed" },
          theme: "light",
          git: {
            defaultMergeMethod: "merge_commit",
          },
          chat: {
            showThinkingMessages: false,
          },
          kanban: {
            doneVisibleDays: 1,
          },
          workspaces: {
            repo: {
              workspaceId: "repo",
              workspaceName: "Repo",
              checkouts: [{ runnerId: RUNNER_ID, checkout: { repoPath: "/repo" } }],
              branchPrefix: "obp",
              defaultTargetBranch: { remote: "origin", branch: "main" },
              git: {},
              hooks: { beforeWorktreeRemoval: [] },
              worktreeCopyPaths: [],
              promptOverrides: {},
              promptAppends: {},
              agentDefaults: {},
            },
          },
          globalPromptOverrides: {},
          globalPromptAppends: {},
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const snapshot = await client.workspaceGetSettingsSnapshot();

    expect(snapshot.system).toEqual({ preferredOpenInToolId: "zed" });
    expect(snapshot.theme).toBe("light");
    expect(Object.keys(snapshot.workspaces)).toEqual(["repo"]);
    expect(calls).toEqual([
      {
        command: "workspace_get_settings_snapshot",
        args: undefined,
      },
    ]);
  });

  test("workspaceReplaceAgentStudioState uses the narrow IPC route", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "workspace_replace_agent_studio_state") {
        return {
          workspaceId: "repo",
          workspaceName: "Repo",
          checkouts: [{ runnerId: RUNNER_ID, checkout: { repoPath: "/repo" } }],
          defaultTargetBranch: { remote: "origin", branch: "main" },
          agentStudioState: {
            openTaskIds: ["task-1"],
            activeTask: {
              taskId: "task-1",
              role: "build",
              externalSessionId: "session-1",
            },
          },
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const result = await client.workspaceReplaceAgentStudioState("repo", {
      openTaskIds: ["task-1"],
      activeTask: {
        taskId: "task-1",
        role: "build",
        externalSessionId: "session-1",
      },
    });

    expect(result.agentStudioState.activeTask?.externalSessionId).toBe("session-1");
    expect(calls).toEqual([
      {
        command: "workspace_replace_agent_studio_state",
        args: {
          workspaceId: "repo",
          state: {
            openTaskIds: ["task-1"],
            activeTask: {
              taskId: "task-1",
              role: "build",
              externalSessionId: "session-1",
            },
          },
        },
      },
    ]);
  });

  test("workspaceApplyAgentStudioStateAction sends a typed tab action", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "workspace_apply_agent_studio_state_action") {
        return {
          workspaceId: "repo",
          workspaceName: "Repo",
          checkouts: [{ runnerId: RUNNER_ID, checkout: { repoPath: "/repo" } }],
          defaultTargetBranch: { remote: "origin", branch: "main" },
          agentStudioState: { openTaskIds: ["task-1"] },
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const result = await client.workspaceApplyAgentStudioStateAction("repo", {
      type: "ensure_tab",
      taskId: "task-1",
    });

    expect(result.agentStudioState.openTaskIds).toEqual(["task-1"]);
    expect(calls).toEqual([
      {
        command: "workspace_apply_agent_studio_state_action",
        args: { workspaceId: "repo", action: { type: "ensure_tab", taskId: "task-1" } },
      },
    ]);
  });

  test("workspaceSaveSettingsSnapshot sends edited fields and preserves owner results", async () => {
    const response = {
      type: "saved" as const,
      shared: "saved" as const,
      preferences: "saved" as const,
      runtimeApplications: [],
      workspaces: [],
    };
    const { client, calls } = createClient((command) => {
      if (command === "workspace_save_settings_snapshot") return response;
      throw new Error(`Unexpected command: ${command}`);
    });
    const patch = {
      global: {
        git: { defaultMergeMethod: "squash" as const },
        chat: { showThinkingMessages: false },
      },
    };
    expect(await client.workspaceSaveSettingsSnapshot(patch)).toEqual(response);
    expect(calls).toEqual([
      { command: "workspace_save_settings_snapshot", args: { snapshot: patch } },
    ]);
  });

  test("workspaceUpdateAgentModelFavorites sends only one qualified change", async () => {
    const target = {
      runnerId: RUNNER_ID,
      runtimeKind: "codex" as const,
      runtimeProfileId: "codex:work",
      providerId: "codex",
      modelId: "gpt-6.3-astra",
    };
    const change = { target, favorite: true };
    const { client, calls } = createClient((command) => {
      if (command === "workspace_update_agent_model_favorites") return [target];
      throw new Error(`Unexpected command: ${command}`);
    });
    expect(await client.workspaceUpdateAgentModelFavorites(change)).toEqual([target]);
    expect(calls).toEqual([
      { command: "workspace_update_agent_model_favorites", args: { change } },
    ]);
    await expect(
      client.workspaceUpdateAgentModelFavorites({
        target: { ...target, runtimeProfileId: "claude" },
        favorite: false,
      }),
    ).rejects.toThrow(/Runtime profile .*claude.* does not match runtime .*codex/);
    expect(calls).toHaveLength(1);
  });

  test("workspaceUpdateKanbanTaskCardView returns the saved view", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "workspace_update_kanban_task_card_view") return "compact";
      throw new Error(`Unexpected command: ${command}`);
    });
    expect(await client.workspaceUpdateKanbanTaskCardView("compact")).toBe("compact");
    expect(calls).toEqual([
      { command: "workspace_update_kanban_task_card_view", args: { taskCardView: "compact" } },
    ]);
  });

  test("workspaceUpdateSidebarSessionGrouping returns the saved mode through its own route", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "workspace_update_sidebar_session_grouping") return "none";
      throw new Error(`Unexpected command: ${command}`);
    });
    expect(await client.workspaceUpdateSidebarSessionGrouping("none")).toBe("none");
    expect(calls).toEqual([
      { command: "workspace_update_sidebar_session_grouping", args: { grouping: "none" } },
    ]);
  });

  test("workspaceDetectGithubRepository uses dedicated IPC route", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "workspace_detect_github_repository") {
        return {
          host: "github.com",
          owner: "openai",
          name: "openducktor",
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const result = await client.workspaceDetectGithubRepository(workspace);

    expect(result).toEqual({
      host: "github.com",
      owner: "openai",
      name: "openducktor",
    });
    expect(calls).toEqual([
      {
        command: "workspace_detect_github_repository",
        args: {
          workspaceId: "workspace-1",
        },
      },
    ]);
  });

  test("workspaceGetGitProviderContext uses the provider context IPC route", async () => {
    const health = {
      providerId: "github" as const,
      enabled: true,
      available: true,
      executablePath: "/opt/homebrew/bin/gh",
      version: "gh version 2.80.0",
      authenticated: true,
      account: "octocat",
      repositoryMappingValid: true,
    };
    const context = {
      descriptor: {
        id: "github",
        label: "GitHub",
        description: "GitHub repository hosting and Pull Request integration.",
        capabilities: {
          supportsPullRequests: true,
          supportsPullRequestReview: true,
        },
      },
      config: {
        id: "github",
        enabled: true,
        autoDetected: false,
      },
      health,
    };
    const { client, calls } = createClient((command) => {
      if (command === "workspace_get_git_provider_context") {
        return context;
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(client.workspaceGetGitProviderContext(workspace)).resolves.toEqual(context);
    expect(calls).toEqual([
      {
        command: "workspace_get_git_provider_context",
        args: { workspaceId: "workspace-1" },
      },
    ]);
  });

  test("taskDelete uses expected IPC route and payload", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "task_delete") {
        return { ok: true };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const result = await client.taskDelete(workspace, "task-1");
    expect(result.ok).toBe(true);
    expect(calls).toEqual([
      {
        command: "task_delete",
        args: { workspaceId: "workspace-1", taskId: "task-1" },
      },
    ]);
  });

  test("taskDelete rejects malformed ack payloads", async () => {
    const { client } = createClient((command) => {
      if (command === "task_delete") {
        return { ok: "true" };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(client.taskDelete(workspace, "task-1")).rejects.toThrow();
  });

  test("taskReset uses the dedicated IPC route", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "task_reset") {
        return makeTaskCardPayload();
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const task = await client.taskReset(workspace, "task-1");

    expect(task.id).toBe("task-1");
    expect(calls).toEqual([
      {
        command: "task_reset",
        args: { workspaceId: "workspace-1", taskId: "task-1" },
      },
    ]);
  });

  test("taskClose uses the dedicated IPC route", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "task_close") {
        return { ...makeTaskCardPayload(), status: "closed" };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const task = await client.taskClose(workspace, "task-1", false);

    expect(task.status).toBe("closed");
    expect(calls).toEqual([
      {
        command: "task_close",
        args: {
          workspaceId: "workspace-1",
          taskId: "task-1",
          removeWorktree: false,
        },
      },
    ]);
  });

  test("taskApplyEvent sends the workflow event to its IPC route", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "task_apply_event") {
        return makeTaskCardPayload();
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const task = await client.taskApplyEvent(workspace, "task-1", "hold");

    expect(task.id).toBe("task-1");
    expect(calls).toEqual([
      {
        command: "task_apply_event",
        args: { workspaceId: "workspace-1", taskId: "task-1", eventId: "hold" },
      },
    ]);
  });

  test("task worktree commands use their IPC routes", async () => {
    const impact = {
      worktreePaths: ["/worktrees/task-1"],
      branchNames: ["odt/task-1"],
      uncommittedFileCount: 3,
      mergeCandidate: true,
      branchOid: "tip",
    };
    const owners = {
      owners: { checkoutWorkspaces: [], tasks: [], chats: [], historyChats: [] },
      historyReadErrors: [],
    };
    const { client, calls } = createClient((command) => {
      if (command === "task_worktree_cleanup_impact_get") return impact;
      if (command === "task_worktree_owners_get") return owners;
      if (command === "task_worktree_remove") return null;
      throw new Error(`Unexpected command: ${command}`);
    });
    const ownersInput = {
      ...workspace,
      taskIds: ["task-1"],
      operation: "delete" as const,
    };

    expect(await client.taskWorktreeCleanupImpactGet(workspace, "task-1")).toEqual(impact);
    expect(await client.taskWorktreeOwnersGet(ownersInput)).toEqual(owners);
    await client.taskWorktreeRemove(workspace, "task-1");

    expect(calls).toEqual([
      {
        command: "task_worktree_cleanup_impact_get",
        args: { workspaceId: "workspace-1", taskId: "task-1" },
      },
      { command: "task_worktree_owners_get", args: ownersInput },
      {
        command: "task_worktree_remove",
        args: { workspaceId: "workspace-1", taskId: "task-1" },
      },
    ]);
  });

  test("merge status commands parse the workspace snapshot", async () => {
    // The reply of a host that predates close failures.
    const snapshot = {
      workspaceId: "workspace-1",
      tasks: [
        {
          taskId: "task-1",
          branch: "odt/task-1",
          targetBranch: { remote: "origin", branch: "main" },
          result: {
            kind: "merged" as const,
            checkedAt: "2026-10-01T00:00:00.000Z",
            branchOid: "tip",
          },
        },
      ],
    };
    const { client, calls } = createClient((command) => {
      if (command === "task_merge_status_get" || command === "task_merge_status_check") {
        return snapshot;
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    // A host older than the close failures omits them, so the client reads an empty list.
    const parsed: ClientResult<"taskMergeStatusGet"> = { ...snapshot, autoCloseFailures: [] };
    expect(await client.taskMergeStatusGet(workspace)).toEqual(parsed);
    expect(await client.taskMergeStatusCheck(workspace)).toEqual(parsed);
    expect(calls.map((call) => call.command)).toEqual([
      "task_merge_status_get",
      "task_merge_status_check",
    ]);
  });

  test("resolves a Git comparison target for the selected working directory", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "git_comparison_target_get")
        return { kind: "unavailable", reason: "No upstream branch" };
      throw new Error(`Unexpected command: ${command}`);
    });
    await expect(
      client.gitGetComparisonTarget(checkout, "/worktree", { branch: "@{upstream}" }),
    ).resolves.toEqual({ kind: "unavailable", reason: "No upstream branch" });
    expect(calls).toEqual([
      {
        command: "git_comparison_target_get",
        args: { ...checkout, workingDir: "/worktree", target: { branch: "@{upstream}" } },
      },
    ]);
  });

  test("sends the refresh ID of branch and comparison reads", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "git_get_current_branch") return { name: "main", detached: false };
      if (command === "git_comparison_target_get")
        return { kind: "available", reference: "refs/heads/main" };
      throw new Error(`Unexpected command: ${command}`);
    });
    const readContext = { refreshId: "refresh" };
    await client.gitGetCurrentBranch(checkout, "/worktree", readContext);
    await client.gitGetComparisonTarget(checkout, "/worktree", { branch: "main" }, readContext);
    expect(calls).toEqual([
      {
        command: "git_get_current_branch",
        args: { ...checkout, workingDir: "/worktree", readContext },
      },
      {
        command: "git_comparison_target_get",
        args: {
          ...checkout,
          workingDir: "/worktree",
          target: { branch: "main" },
          readContext,
        },
      },
    ]);
  });

  test("git commands use expected IPC routes and payloads", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "git_get_branches") {
        return [{ name: "main", isCurrent: true, isRemote: false }];
      }
      if (command === "git_get_current_branch" || command === "git_switch_branch") {
        return { name: "main", detached: false };
      }
      if (command === "git_create_worktree") {
        return { branch: "feature/task-1", worktreePath: "/tmp/wt/task-1" };
      }
      if (command === "git_commit_all") {
        return { outcome: "no_changes", output: "nothing to commit" };
      }
      if (command === "git_rebase_branch") {
        return { outcome: "rebased", output: "rebased onto origin/main" };
      }
      if (command === "git_remove_worktree") {
        return { ok: true };
      }
      if (command === "git_push_branch") {
        return {
          outcome: "pushed",
          remote: "origin",
          branch: "feature/task-1",
          output: "Everything up-to-date",
        };
      }
      if (command === "git_rebase_abort") {
        return { outcome: "aborted", output: "rebase aborted" };
      }
      if (command === "git_fetch_remote") {
        return {
          outcome: "fetched",
          output: "From origin\n * [new branch]      main -> origin/main",
        };
      }
      if (command === "git_pull_branch") {
        return { outcome: "pulled", output: "updated from origin/feature/task-1" };
      }
      if (command === "git_get_worktree_status") {
        return {
          currentBranch: { name: "feature/task-1", detached: false },
          fileStatuses: [{ path: "src/main.ts", status: "M", staged: false }],
          fileDiffs: [
            {
              file: "src/main.ts",
              type: "modified",
              additions: 2,
              deletions: 1,
              diff: "@@ -1 +1 @@",
            },
          ],
          targetAheadBehind: { ahead: 1, behind: 0 },
          upstreamAheadBehind: { outcome: "tracking", ahead: 1, behind: 0 },
          snapshot: {
            effectiveWorkingDir: "/tmp/wt/task-1",
            targetBranch: "origin/main",
            diffScope: "target",
            observedAtMs: 1731000000000,
            hashVersion: 1,
            statusHash: "0123456789abcdef",
            diffHash: "fedcba9876543210",
          },
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const branches = await client.gitGetBranches(checkout);
    const current = await client.gitGetCurrentBranch(checkout);
    const switched = await client.gitSwitchBranch(checkout, "feature/task-1", { create: true });
    const worktree = await client.gitCreateWorktree(checkout, "/tmp/wt/task-1", "feature/task-1", {
      createBranch: true,
    });
    const removed = await client.gitRemoveWorktree(checkout, "/tmp/wt/task-1", { force: true });
    const committed = await client.gitCommitAll(checkout, "Build all changes");
    const rebased = await client.gitRebaseBranch(checkout, "origin/main", "/tmp/wt/task-1");
    const aborted = await client.gitRebaseAbort(checkout, "/tmp/wt/task-1");
    const fetched = await client.gitFetchRemote(checkout, "origin/main", {
      force: true,
      workingDir: "/tmp/wt/task-1",
    });
    const pulled = await client.gitPullBranch(checkout, "/tmp/wt/task-1");
    const pushed = await client.gitPushBranch(checkout, "feature/task-1", {
      remote: "origin",
      setUpstream: true,
      forceWithLease: true,
      workingDir: "/tmp/wt/task-1",
    });
    const worktreeStatus = await client.gitGetWorktreeStatus(
      checkout,
      "origin/main",
      "target",
      "/tmp/wt/task-1",
    );

    expect(branches).toHaveLength(1);
    expect(current.detached).toBe(false);
    expect(switched.name).toBe("main");
    expect(worktree.worktreePath).toBe("/tmp/wt/task-1");
    expect(removed.ok).toBe(true);
    expect(committed.outcome).toBe("no_changes");
    expect(rebased.outcome).toBe("rebased");
    expect(aborted.outcome).toBe("aborted");
    expect(fetched.outcome).toBe("fetched");
    expect(fetched.output.includes("origin/main")).toBe(true);
    expect(pulled.outcome).toBe("pulled");
    expect(pushed.outcome).toBe("pushed");
    expect(pushed.remote).toBe("origin");
    expect(worktreeStatus.currentBranch.name).toBe("feature/task-1");
    expect(worktreeStatus.targetAheadBehind.ahead).toBe(1);

    expect(calls.map((entry) => entry.command)).toEqual([
      "git_get_branches",
      "git_get_current_branch",
      "git_switch_branch",
      "git_create_worktree",
      "git_remove_worktree",
      "git_commit_all",
      "git_rebase_branch",
      "git_rebase_abort",
      "git_fetch_remote",
      "git_pull_branch",
      "git_push_branch",
      "git_get_worktree_status",
    ]);
    expect(calls[2]?.args).toEqual({
      ...checkout,
      branch: "feature/task-1",
      create: true,
    });
    expect(calls[3]?.args).toEqual({
      ...checkout,
      worktreePath: "/tmp/wt/task-1",
      branch: "feature/task-1",
      createBranch: true,
    });
    expect(calls[4]?.args).toEqual({
      ...checkout,
      worktreePath: "/tmp/wt/task-1",
      force: true,
    });
    expect(calls[5]?.args).toEqual({
      ...checkout,
      message: "Build all changes",
      workingDir: null,
    });
    expect(calls[6]?.args).toEqual({
      ...checkout,
      targetBranch: "origin/main",
      workingDir: "/tmp/wt/task-1",
    });
    expect(calls[7]?.args).toEqual({
      ...checkout,
      workingDir: "/tmp/wt/task-1",
    });
    expect(calls[8]?.args).toEqual({
      ...checkout,
      targetBranch: "origin/main",
      workingDir: "/tmp/wt/task-1",
      force: true,
    });
    expect(calls[9]?.args).toEqual({
      ...checkout,
      workingDir: "/tmp/wt/task-1",
    });
    expect(calls[10]?.args).toEqual({
      ...checkout,
      branch: "feature/task-1",
      remote: "origin",
      setUpstream: true,
      forceWithLease: true,
      workingDir: "/tmp/wt/task-1",
    });
    expect(calls[11]?.args).toEqual({
      ...checkout,
      targetBranch: "origin/main",
      diffScope: "target",
      workingDir: "/tmp/wt/task-1",
    });
  });

  test("gitRemoveWorktree rejects malformed ack payloads", async () => {
    const { client } = createClient((command) => {
      if (command === "git_remove_worktree") {
        return {};
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(client.gitRemoveWorktree(checkout, "/tmp/wt/task-1")).rejects.toThrow();
  });

  test("git commit-all, fetch, pull, and rebase parse and reject malformed host payloads", async () => {
    const { client } = createClient((command) => {
      if (command === "git_commit_all") {
        return { outcome: "committed" };
      }
      if (command === "git_fetch_remote") {
        return {};
      }
      if (command === "git_pull_branch") {
        return { outcome: "pulled" };
      }
      if (command === "git_rebase_branch") {
        return { outcome: "conflicts", conflictedFiles: ["src/index.ts"] };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(client.gitCommitAll(checkout, "Build all changes")).rejects.toThrow();
    await expect(
      client.gitFetchRemote(checkout, "origin/main", { force: false }),
    ).rejects.toThrow();
    await expect(client.gitPullBranch(checkout)).rejects.toThrow();
    await expect(client.gitRebaseBranch(checkout, "origin/main")).rejects.toThrow();
  });

  test("git change selection, staged commit, and history send parsed requests", async () => {
    const branch = { name: "feature", detached: false, revision: "a".repeat(40) };
    const snapshot = {
      hashVersion: 2,
      statusHash: "0123456789abcdef",
      diffHash: "fedcba9876543210",
    };
    const localChanges = {
      currentBranch: branch,
      fileStatuses: [],
      unstaged: { fileStatuses: [], fileDiffs: [], snapshot },
      staged: { fileStatuses: [], fileDiffs: [], snapshot },
      conflicted: { fileStatuses: [], fileDiffs: [] },
      upstreamAheadBehind: { outcome: "untracked", ahead: 0 },
      snapshot: {
        effectiveWorkingDir: "/repo",
        targetBranch: "HEAD",
        diffScope: "uncommitted",
        observedAtMs: 1,
        ...snapshot,
      },
    };
    const { client, calls } = createClient((command) => {
      if (command === "git_change_selection") {
        return { affectedPaths: ["src/main.ts"], localChanges };
      }
      if (command === "git_commit_staged") return { outcome: "no_changes", output: "none" };
      if (command === "git_commit_all") return { outcome: "no_changes", output: "none" };
      if (command === "git_get_history_page") return { outcome: "no_commits" };
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(
      client.gitChangeSelection({
        ...checkout,
        expectedBranch: branch,
        snapshots: { unstaged: snapshot, staged: snapshot },
        action: "stage",
        group: "staged",
        selection: { kind: "all" },
      }),
    ).rejects.toThrow("Stage applies only to unstaged changes.");
    expect(calls).toHaveLength(0);

    const changed = await client.gitChangeSelection({
      ...checkout,
      expectedBranch: branch,
      snapshots: { unstaged: snapshot, staged: snapshot },
      action: "discard",
      group: "staged",
      selection: { kind: "hunk", filePath: "src/main.ts", hunkIndex: 0 },
    });
    // The result keeps the local changes that Git shows after the write.
    expect(changed.localChanges.staged.snapshot).toEqual(snapshot);
    await client.gitCommitStaged({
      ...checkout,
      message: "Ship",
      expectedBranch: branch,
      stagedSnapshot: snapshot,
    });
    await client.gitCommitAll(checkout, "Ship all", "/worktree", branch);
    await client.gitGetHistoryPage({
      ...checkout,
      targetReference: "refs/remotes/origin/main",
      expectedBranch: branch,
    });

    expect(calls.map((call) => [call.command, call.args?.workingDir])).toEqual([
      ["git_change_selection", null],
      ["git_commit_staged", null],
      ["git_commit_all", "/worktree"],
      ["git_get_history_page", null],
    ]);
    expect(calls[2]?.args).toMatchObject({ expectedBranch: branch });
  });

  test("git worktree status rejects malformed hash metadata payloads", async () => {
    const { client } = createClient((command) => {
      if (command === "git_get_worktree_status") {
        return {
          currentBranch: { name: "feature/task-1", detached: false },
          fileStatuses: [{ path: "src/main.ts", status: "M", staged: false }],
          fileDiffs: [
            {
              file: "src/main.ts",
              type: "modified",
              additions: 2,
              deletions: 1,
              diff: "@@ -1 +1 @@",
            },
          ],
          targetAheadBehind: { ahead: 1, behind: 0 },
          upstreamAheadBehind: { outcome: "tracking", ahead: 1, behind: 0 },
          snapshot: {
            effectiveWorkingDir: "/tmp/wt/task-1",
            targetBranch: "origin/main",
            diffScope: "target",
            observedAtMs: 1731000000000,
            hashVersion: 1,
            statusHash: "status-hash",
            diffHash: "fedcba9876543210",
          },
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(
      client.gitGetWorktreeStatus(checkout, "origin/main", "target", "/tmp/wt/task-1"),
    ).rejects.toThrow();
  });

  test("git pull parses typed conflicts outcome", async () => {
    const { client } = createClient((command) => {
      if (command === "git_pull_branch") {
        return {
          outcome: "conflicts",
          conflictedFiles: ["src/index.ts"],
          output: "Automatic merge failed; fix conflicts and then commit the result.",
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const result = await client.gitPullBranch(checkout);

    expect(result).toEqual({
      outcome: "conflicts",
      conflictedFiles: ["src/index.ts"],
      output: "Automatic merge failed; fix conflicts and then commit the result.",
    });
  });

  test("tasksList rejects malformed host payloads", async () => {
    const { client } = createClient(() => ({ tasks: [] }));
    await expect(client.tasksList(workspace)).rejects.toThrow();
  });

  test("runtime commands use expected IPC routes", async () => {
    const status = {
      kind: "opencode",
      enabled: true,
      configuredExecutablePath: "",
      effectiveExecutablePath: "/bin/opencode",
      version: "1.18.34",
      state: "ready",
      trigger: "host_startup",
      runtimeId: "runtime-main",
      startedAt: "2026-02-17T12:00:00.000Z",
      updatedAt: "2026-02-17T12:00:00.000Z",
      failure: null,
      revision: 1,
    };
    const impact = { kinds: [], workspaces: [], confirmation: "confirm-1" };
    const { client, calls } = createClient((command) => {
      switch (command) {
        case "runtime_definitions_list":
          return [structuredClone(OPENCODE_RUNTIME_DESCRIPTOR)];
        case "task_worktree_get":
          return { workingDirectory: "/repo/worktrees/task-1" };
        case "runtime_status":
          return {
            hostInstanceId: "host-1",
            runtimes: [status],
            mcpBridge: {
              state: "ready",
              hostUrl: "http://127.0.0.1:1",
              failure: null,
              updatedAt: "2026-02-17T12:00:00.000Z",
              revision: 1,
            },
          };
        case "runtime_restart_impact":
          return impact;
        case "runtime_restart":
          return { type: "completed", status };
        default:
          throw new Error(`Unexpected command: ${command}`);
      }
    });

    const definitions = await client.runtimeDefinitionsList();
    const qaTarget = await client.taskWorktreeGet(workspace, "task-1");
    const snapshot = await client.runtimeStatus(RUNNER_ID);
    const reviewed = await client.runtimeRestartImpact(RUNNER_ID, "opencode");
    const restarted = await client.runtimeRestart(RUNNER_ID, "opencode", reviewed.confirmation);

    expect(definitions[0]?.workflowToolAliasesByCanonical).toEqual(
      OPENCODE_RUNTIME_DESCRIPTOR.workflowToolAliasesByCanonical,
    );
    expect(qaTarget).toEqual({ workingDirectory: "/repo/worktrees/task-1" });
    expect(snapshot.runtimes[0]?.state).toBe("ready");
    expect(restarted.type).toBe("completed");
    expect(snapshot.mcpBridge.state).toBe("ready");
    expect(calls).toEqual([
      { command: "runtime_definitions_list", args: {} },
      {
        command: "task_worktree_get",
        args: { workspaceId: "workspace-1", taskId: "task-1" },
      },
      { command: "runtime_status", args: { runnerId: RUNNER_ID } },
      {
        command: "runtime_restart_impact",
        args: { runnerId: RUNNER_ID, runtimeKind: "opencode" },
      },
      {
        command: "runtime_restart",
        args: { runnerId: RUNNER_ID, runtimeKind: "opencode", confirmation: "confirm-1" },
      },
    ]);
  });

  test("runtime restart rejects a malformed host result", async () => {
    const { client } = createClient((command) => {
      if (command === "runtime_restart") {
        return { type: "restarted" };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(client.runtimeRestart(RUNNER_ID, "opencode", "confirm-1")).rejects.toThrow();
  });

  test("build continuation target returns null when host reports no target", async () => {
    const { client } = createClient((command) => {
      if (command === "task_worktree_get") {
        return null;
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    expect(await client.taskWorktreeGet(workspace, "task-1")).toBe(null);
  });

  test("task stop impact parses the previewed stoppable session count", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "task_stop_impact_get") {
        return { stoppableSessionCount: 3 };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const impact = await client.taskStopImpactGet(workspace, ["task-1", "task-2"], {
      operation: "delete",
    });

    expect(impact).toEqual({ stoppableSessionCount: 3 });
    expect(calls).toEqual([
      {
        command: "task_stop_impact_get",
        args: {
          workspaceId: "workspace-1",
          taskIds: ["task-1", "task-2"],
          operation: "delete",
        },
      },
    ]);
  });

  test("session ack commands reject malformed host payloads", async () => {
    const { client } = createClient((command) => {
      switch (command) {
        case "agent_session_stop":
          return { ok: "nope" };
        default:
          throw new Error(`Unexpected command: ${command}`);
      }
    });

    await expect(
      client.agentSessionStop({
        workspaceId: "repo",
        runnerId: RUNNER_ID,
        taskId: "task-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktrees/task-1",
        externalSessionId: "external-session-1",
      }),
    ).rejects.toThrow();
  });

  test("agentSessionStop uses the session-oriented IPC route", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "agent_session_stop") {
        return { ok: true };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const result = await client.agentSessionStop({
      workspaceId: "repo",
      runnerId: RUNNER_ID,
      taskId: "task-1",
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktrees/task-1",
      externalSessionId: "external-session-1",
    });

    expect(result.ok).toBe(true);
    expect(calls).toEqual([
      {
        command: "agent_session_stop",
        args: {
          runnerId: RUNNER_ID,
          request: {
            workspaceId: "repo",
            runnerId: RUNNER_ID,
            taskId: "task-1",
            runtimeKind: "opencode",
            workingDirectory: "/repo/worktrees/task-1",
            externalSessionId: "external-session-1",
          },
        },
      },
    ]);
  });

  test("agent session history commands use expected IPC routes", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "agent_sessions_list") {
        return makeTaskMetadataPayload().agentSessions;
      }
      if (command === "agent_session_delete") {
        return true;
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const history = await client.agentSessionsList(workspace, "task-1");
    const first = history[0];
    if (!first) {
      throw new Error("Expected persisted session history entry");
    }
    await client.agentSessionDelete(workspace, "task-1", first);

    expect(history).toHaveLength(1);
    expect(calls.map((entry) => entry.command)).toEqual([
      "agent_sessions_list",
      "agent_session_delete",
    ]);
    expect(calls[0]?.args).toEqual({
      workspaceId: "workspace-1",
      taskId: "task-1",
    });
  });

  test("agentSessionsListForTasks uses one command and parses the batch response", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "agent_sessions_list_for_tasks") {
        return [
          {
            taskId: "task-1",
            agentSessions: [
              {
                runnerId: RUNNER_ID,
                externalSessionId: "session-opencode-1",
                role: "spec",
                startedAt: "2026-02-18T17:20:00Z",
                runtimeKind: "opencode",
                workingDirectory: "/repo",
                selectedModel: null,
              },
            ],
          },
        ];
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const sessions = await client.agentSessionsListForTasks(workspace, ["task-2", "task-1"]);

    expect(sessions).toHaveLength(1);
    expect(calls).toEqual([
      {
        command: "agent_sessions_list_for_tasks",
        args: { workspaceId: "workspace-1", taskIds: ["task-2", "task-1"] },
      },
    ]);
  });

  test("agentSessionsList stays authoritative after a newer batch read", async () => {
    const batchSession = {
      runnerId: RUNNER_ID,
      externalSessionId: "session-opencode-2",
      role: "build",
      startedAt: "2026-02-19T17:20:00Z",
      runtimeKind: "opencode",
      workingDirectory: "/repo",
      selectedModel: null,
    };
    const latestSession = { ...batchSession, externalSessionId: "session-opencode-3" };
    const { client, calls } = createClient((command) => {
      if (command === "workflow_artifact_get") {
        return makeTaskMetadataPayload().artifacts.spec;
      }
      if (command === "agent_sessions_list_for_tasks") {
        return [{ taskId: "task-1", agentSessions: [batchSession] }];
      }
      if (command === "agent_sessions_list") {
        return [latestSession];
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await client.workflowArtifactGet(workspace, "task-1", "spec");
    await client.agentSessionsListForTasks(workspace, ["task-1"]);
    const sessions = await client.agentSessionsList(workspace, "task-1");

    expect(sessions.map((session) => session.externalSessionId)).toEqual(["session-opencode-3"]);
    expect(calls.map((call) => call.command)).toEqual([
      "workflow_artifact_get",
      "agent_sessions_list_for_tasks",
      "agent_sessions_list",
    ]);
  });

  test("agentSessionsListForTasks rejects invalid nested session entries", async () => {
    const { client } = createClient((command) => {
      if (command === "agent_sessions_list_for_tasks") {
        return [
          {
            taskId: "task-1",
            agentSessions: [
              {
                runnerId: RUNNER_ID,
                externalSessionId: "session-opencode-1",
                role: " ",
                startedAt: "2026-02-18T17:20:00Z",
                runtimeKind: "opencode",
                workingDirectory: "/repo",
                selectedModel: null,
              },
            ],
          },
        ];
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(client.agentSessionsListForTasks(workspace, ["task-1"])).rejects.toThrow("role");
  });

  test("agentSessionsList rejects invalid persisted agent session entries", async () => {
    const { client } = createClient((command) => {
      if (command === "agent_sessions_list") {
        return [
          {
            runnerId: RUNNER_ID,
            externalSessionId: "ext-1",
            role: " ",
            startedAt: "2026-02-18T17:20:00Z",
            runtimeKind: "opencode",
            workingDirectory: "/repo",
            selectedModel: null,
          },
        ];
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(client.agentSessionsList(workspace, "task-1")).rejects.toThrow("role");
  });

  test("taskDirectMerge sends structured squash input", async () => {
    const expected = {
      taskStatus: "human_review" as const,
      sourceBranch: "odt/task-1",
      targetBranch: { remote: "origin", branch: "main" },
    };
    const { client, calls } = createClient((command) => {
      if (command === "task_direct_merge") {
        return {
          outcome: "completed",
          task: makeTaskCardPayload(),
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await client.taskDirectMerge(workspace, "task-1", {
      expected,
      mergeMethod: "squash",
      squashCommitMessage: "feat: add Microsoft login",
      removeWorktree: true,
    });

    expect(calls).toEqual([
      {
        command: "task_direct_merge",
        args: {
          workspaceId: "workspace-1",
          taskId: "task-1",
          input: {
            expected,
            mergeMethod: "squash",
            squashCommitMessage: "feat: add Microsoft login",
            removeWorktree: true,
          },
        },
      },
    ]);
  });

  test("repo pull request sync rejects a malformed host acknowledgement", async () => {
    const { client } = createClient((command) => {
      if (command === "repo_pull_request_sync") {
        return {};
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(client.repoPullRequestSync(workspace)).rejects.toThrow("ok");
  });

  test("repo pull request sync sends the captured identity and preserves typed skips", async () => {
    const skipped: ClientResult<"repoPullRequestSync"> = {
      ok: false,
      reason: "workspace_closed",
      message: "Reopen the workspace.",
    };
    const { client, calls } = createClient(() => skipped);
    const capturedWorkspace = { ...workspace, workspaceName: "Captured" };
    expect(await client.repoPullRequestSync(capturedWorkspace)).toEqual(skipped);
    expect(calls).toEqual([
      {
        command: "repo_pull_request_sync",
        args: { workspaceId: "workspace-1" },
      },
    ]);
  });

  test.each([
    { ok: false },
    { ok: false, reason: "unknown", message: "Reason" },
    { ok: false, reason: "disabled", message: " " },
  ])("rejects an incomplete sync skip response %j", async (response) => {
    const { client } = createClient(() => response);
    await expect(client.repoPullRequestSync(workspace)).rejects.toThrow();
  });

  test("taskPullRequestUnlink maps a validated boolean host response", async () => {
    const { client, calls } = createClient((command) => {
      if (command === "task_pull_request_unlink") {
        return true;
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(client.taskPullRequestUnlink(workspace, "task-1")).resolves.toEqual({ ok: true });
    expect(calls).toEqual([
      {
        command: "task_pull_request_unlink",
        args: { workspaceId: "workspace-1", taskId: "task-1" },
      },
    ]);
  });

  test("taskPullRequestUnlink propagates a host failure", async () => {
    const hostFailure = new Error("Failed to unlink pull request");
    const { client } = createClient((command) => {
      if (command === "task_pull_request_unlink") {
        throw hostFailure;
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(client.taskPullRequestUnlink(workspace, "task-1")).rejects.toBe(hostFailure);
  });
});
