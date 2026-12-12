import { describe, expect, test } from "bun:test";
import {
  type AgentSessionLiveSnapshot,
  type OdtCaller,
  type RuntimeKind,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { WorkspaceRuntimeSessionOwner } from "../../ports/workspace-session-store-port";
import { composeManagedCallerResolver } from "./managed-caller-resolver";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createCallerChainResolver } from "./caller-chain-resolver";
import {
  createSavedOwnerResolver,
  type CreateSavedOwnerResolverInput,
} from "./saved-owner-resolver";

type LiveLink = Pick<AgentSessionLiveSnapshot, "ref" | "parentExternalSessionId">;

const liveLink = (
  externalSessionId: string,
  parentExternalSessionId: string | undefined,
  overrides: { workspaceId?: string; runtimeKind?: RuntimeKind } = {},
): LiveLink => {
  const link: LiveLink = {
    ref: {
      runnerId: TEST_RUNNER_ID,
      workspaceId: overrides.workspaceId ?? "repo",
      runtimeKind: overrides.runtimeKind ?? "opencode",
      workingDirectory: "/repo/.worktrees/task-1",
      externalSessionId,
    },
  };
  if (parentExternalSessionId !== undefined) {
    link.parentExternalSessionId = parentExternalSessionId;
  }
  return link;
};

const taskOwner = (externalSessionId: string, runtimeKind: RuntimeKind = "opencode") =>
  ({
    workspaceId: "repo",
    kind: "task",
    taskId: "task-1",
    role: "qa",
    runtimeKind,
    runtimeProfileId: runtimeKind,
    externalSessionId,
  }) satisfies WorkspaceRuntimeSessionOwner;

const workspaceOwner = (externalSessionId: string, archived = false) =>
  ({
    workspaceId: "repo",
    kind: "workspace",
    sessionId: "chat-1",
    archived,
    roleSnapshotId: null,
    runtimeKind: "opencode",
    runtimeProfileId: "opencode",
    externalSessionId,
  }) satisfies WorkspaceRuntimeSessionOwner;

const createResolver = ({
  owners = [],
  live = {},
  callerBindings = {},
}: {
  owners?: WorkspaceRuntimeSessionOwner[];
  live?: Partial<Record<RuntimeKind, LiveLink[]>>;
  /** Antigravity caller binding ID to the session that holds it. */
  callerBindings?: Record<string, string>;
}) => {
  const ownerReads: unknown[] = [];
  let liveReads = 0;
  const savedOwners: CreateSavedOwnerResolverInput = {
    runnerId: TEST_RUNNER_ID,
    workspaceSettings: {
      getLocalRepoConfig: (workspaceId) =>
        workspaceId === "repo"
          ? Effect.succeed({
              workspaceId: "repo",
              workspaceName: "Repo",
              checkout: { runnerId: TEST_RUNNER_ID, repoPath: "/repo" },
              branchPrefix: "odt",
              defaultTargetBranch: { remote: "origin", branch: "main" },
              git: {},
              hooks: { beforeWorktreeRemoval: [] },
              actions: { items: [], defaultActionId: null },
              worktreeCopyPaths: [],
              promptOverrides: {},
              promptAppends: {},
              agentDefaults: {},
              agentStudioState: { openTaskIds: [] },
            })
          : Effect.fail(
              new HostValidationError({
                field: "workspaceId",
                message: `Workspace '${workspaceId}' is not configured.`,
              }),
            ),
    },
    workspaceSessions: {
      listRuntimeOwners: (scope) => {
        ownerReads.push(scope);
        return Effect.succeed(
          owners.filter(
            (owner) =>
              scope.filter === undefined ||
              (owner.runtimeKind === scope.filter.runtimeKind &&
                scope.filter.externalSessionIds.includes(owner.externalSessionId)),
          ),
        );
      },
    },
  };
  const liveSessions: Parameters<typeof createCallerChainResolver>[0]["liveSessions"] = {
    list: () => [
      ...(["opencode", "codex", "claude"] as const).map((runtimeKind) => ({
        binding: { runtimeKind },
        listSnapshots: () => {
          liveReads += 1;
          return Effect.succeed(live[runtimeKind] ?? []);
        },
      })),
      {
        binding: { runtimeKind: "antigravity" as const },
        listSnapshots: () => Effect.succeed(live.antigravity ?? []),
        resolveCallerBinding: (callerBindingId: string) => {
          const externalSessionId = callerBindings[callerBindingId];
          return Effect.succeed(
            externalSessionId === undefined
              ? null
              : {
                  runnerId: TEST_RUNNER_ID,
                  workspaceId: "repo",
                  runtimeKind: "antigravity" as const,
                  workingDirectory: "/repo/.worktrees/task-1",
                  externalSessionId,
                },
          );
        },
      },
    ],
  };
  return {
    resolver: composeManagedCallerResolver(
      createCallerChainResolver({ runnerId: TEST_RUNNER_ID, liveSessions }),
      createSavedOwnerResolver(savedOwners),
    ),
    ownerReads,
    liveReads: () => liveReads,
  };
};

const caller = (
  runtimeSessionId: string,
  runtime: Exclude<RuntimeKind, "antigravity"> = "opencode",
): OdtCaller => ({
  runtime,
  runtimeSessionId,
});

const resolveFailure = (
  resolver: ReturnType<typeof createResolver>["resolver"],
  input: Parameters<ReturnType<typeof createResolver>["resolver"]["resolve"]>[0],
): Promise<HostValidationError<object>> =>
  Effect.runPromise(Effect.flip(resolver.resolve(input))).then((error) => {
    if (error._tag !== "HostValidationError") {
      throw new Error(`Expected a caller failure, got ${error._tag}.`);
    }
    return error;
  });

describe("createManagedCallerResolver", () => {
  test("resolves a task agent session to its task", async () => {
    const { resolver, ownerReads, liveReads } = createResolver({
      owners: [workspaceOwner("ses_chat"), taskOwner("ses_qa")],
    });

    const owner = await Effect.runPromise(
      resolver.resolve({ workspaceId: "repo", caller: caller("ses_qa") }),
    );

    expect(owner).toEqual(taskOwner("ses_qa"));
    expect(ownerReads).toEqual([
      {
        workspaceId: "repo",
        filter: {
          runtimeKind: "opencode",
          externalSessionIds: ["ses_qa"],
          runnerId: TEST_RUNNER_ID,
        },
      },
    ]);
    expect(liveReads()).toBe(1);
  });

  test("resolves an Antigravity caller binding to the task of its session", async () => {
    const { resolver, ownerReads } = createResolver({
      owners: [taskOwner("ag-session", "antigravity")],
      callerBindings: { "binding-1": "ag-session" },
    });

    const owner = await Effect.runPromise(
      resolver.resolve({
        workspaceId: "repo",
        caller: { runtime: "antigravity", callerBindingId: "binding-1" },
      }),
    );

    expect(owner).toEqual(taskOwner("ag-session", "antigravity"));
    expect(ownerReads).toEqual([
      {
        workspaceId: "repo",
        filter: {
          runtimeKind: "antigravity",
          externalSessionIds: ["ag-session"],
          runnerId: TEST_RUNNER_ID,
        },
      },
    ]);
  });

  test("rejects an Antigravity caller binding that no open session holds", async () => {
    const { resolver, ownerReads } = createResolver({
      owners: [taskOwner("ag-session", "antigravity")],
    });

    const failure = await resolveFailure(resolver, {
      workspaceId: "repo",
      caller: { runtime: "antigravity", callerBindingId: "forged" },
    });

    expect(failure.field).toBe("caller");
    expect(failure.message).toBe(
      "The Antigravity session with caller binding 'forged' is not open in a running Antigravity runtime.",
    );
    expect(ownerReads).toEqual([]);
  });

  test("resolves an active Workspace Session to its session", async () => {
    const { resolver } = createResolver({ owners: [workspaceOwner("ses_chat")] });

    const owner = await Effect.runPromise(
      resolver.resolve({ workspaceId: "repo", caller: caller("ses_chat") }),
    );

    expect(owner).toEqual(workspaceOwner("ses_chat"));
  });

  test.each(["spec", "planner", "build", "qa"])(
    "keeps the %s role through nested subagents",
    async (role) => {
      const root = { ...taskOwner("ses_root"), role };
      const { resolver } = createResolver({
        owners: [root],
        live: {
          opencode: [
            liveLink("ses_root", undefined),
            liveLink("ses_child", "ses_root"),
            liveLink("ses_grandchild", "ses_child"),
          ],
        },
      });

      const owner = await Effect.runPromise(
        resolver.resolve({ workspaceId: "repo", caller: caller("ses_grandchild") }),
      );

      expect(owner).toEqual(root);
    },
  );

  test("follows Codex subagent threads through the Codex runtime only", async () => {
    const { resolver } = createResolver({
      owners: [taskOwner("thread-root", "codex")],
      live: {
        codex: [liveLink("thread-child", "thread-root", { runtimeKind: "codex" })],
        opencode: [liveLink("thread-other", "thread-root")],
      },
    });

    await expect(
      Effect.runPromise(
        resolver.resolve({ workspaceId: "repo", caller: caller("thread-child", "codex") }),
      ),
    ).resolves.toEqual(taskOwner("thread-root", "codex"));
    const error = await resolveFailure(resolver, {
      workspaceId: "repo",
      caller: caller("thread-other", "codex"),
    });
    expect(error.field).toBe("caller");
  });

  test("rejects a session of the same ID but another runtime kind", async () => {
    const { resolver } = createResolver({ owners: [taskOwner("shared-id", "claude")] });

    const error = await resolveFailure(resolver, {
      workspaceId: "repo",
      caller: caller("shared-id", "opencode"),
    });

    expect(error).toMatchObject({
      field: "caller",
      details: { runtime: "opencode", runtimeSessionId: "shared-id" },
    });
    expect(error.message).toBe(
      "The OpenCode session 'shared-id' does not belong to a task or an active Workspace Session of this workspace.",
    );
  });

  test("rejects an archived Workspace Session", async () => {
    const { resolver } = createResolver({ owners: [workspaceOwner("ses_chat", true)] });

    const error = await resolveFailure(resolver, {
      workspaceId: "repo",
      caller: caller("ses_chat"),
    });

    expect(error.field).toBe("caller");
    expect(error.message).toContain("belongs to an archived Workspace Session");
  });

  test("does not follow parent links of live sessions in another workspace", async () => {
    const { resolver } = createResolver({
      owners: [taskOwner("ses_root")],
      live: { opencode: [liveLink("ses_child", "ses_root", { workspaceId: "other-workspace" })] },
    });

    const error = await resolveFailure(resolver, {
      workspaceId: "repo",
      caller: caller("ses_child"),
    });

    expect(error.field).toBe("caller");
  });

  test("stops at a parent link cycle", async () => {
    const { resolver } = createResolver({
      live: { opencode: [liveLink("ses_a", "ses_b"), liveLink("ses_b", "ses_a")] },
    });

    const error = await resolveFailure(resolver, {
      workspaceId: "repo",
      caller: caller("ses_a"),
    });

    expect(error.field).toBe("caller");
    expect(error.message).toContain("contain a cycle");
  });

  test("rejects a root session that more than one owner claims", async () => {
    const { resolver } = createResolver({
      owners: [taskOwner("ses_root"), workspaceOwner("ses_root")],
    });

    const error = await resolveFailure(resolver, {
      workspaceId: "repo",
      caller: caller("ses_root"),
    });

    expect(error.field).toBe("caller");
    expect(error.message).toContain("more than one task or Workspace Session");
  });

  test("rejects conflicting parent links instead of selecting one root", async () => {
    const { resolver } = createResolver({
      owners: [taskOwner("root-a"), { ...taskOwner("root-b"), taskId: "task-2" }],
      live: {
        opencode: [liveLink("ses_child", "root-a"), liveLink("ses_child", "root-b")],
      },
    });

    const error = await resolveFailure(resolver, {
      workspaceId: "repo",
      caller: caller("ses_child"),
    });

    expect(error.message).toContain("conflicting session parent links");
  });

  test("rejects a nested subagent of an archived Workspace Session", async () => {
    const { resolver } = createResolver({
      owners: [workspaceOwner("ses_root", true)],
      live: { opencode: [liveLink("ses_child", "ses_root")] },
    });

    const error = await resolveFailure(resolver, {
      workspaceId: "repo",
      caller: caller("ses_child"),
    });

    expect(error.message).toContain("archived Workspace Session");
  });

  test("rejects an unknown workspace before reading session owners", async () => {
    const { resolver, ownerReads } = createResolver({ owners: [taskOwner("ses_root")] });

    const error = await resolveFailure(resolver, {
      workspaceId: "unconfigured",
      caller: caller("ses_root"),
    });

    expect(error.field).toBe("workspaceId");
    expect(ownerReads).toEqual([]);
  });
});
