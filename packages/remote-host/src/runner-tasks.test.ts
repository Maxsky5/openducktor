import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { Effect, Stream } from "effect";
import { diffSettingsSnapshot, type AzureDevOpsRepository } from "@openducktor/contracts";
import {
  addGitWorktree,
  gitFixtureCommand,
  gitFixtureEnv,
} from "../../host/src/test-support/git-repository-fixture";
import {
  attachFolder,
  createCheckout,
  createRunnerFixture,
  refusal,
  register,
} from "./runner-network.test-support";

const run = Effect.runPromise;
type Network = Awaited<ReturnType<typeof createRunnerFixture>>;
type TaskFixture = Network & {
  db: Database;
  repoPath: string;
  runnerId: string;
  workspaceId: string;
  taskId: string;
};

// Each case migrates server and runner databases, initializes a Git checkout and connects over WebSocket.
const withTask = async (check: (value: TaskFixture) => Promise<void>) => {
  const network = await createRunnerFixture();
  const { root, server, connect } = network;
  const db = new Database(join(root, "server", "database.sqlite"), { readwrite: true });
  try {
    const { runnerId } = await connect("alpha");
    const repoPath = await createCheckout(join(root, "repo"));
    const workspaceId = await register(server, runnerId, repoPath);
    const { newTaskWorkflow } = await run(
      server.dispatch("workspace_workflow_get", { workspaceId }),
    );
    const { id: taskId } = await run(
      server.dispatch("task_create", {
        workspaceId,
        input: { issueType: "task", title: "Release", priority: 2, workflowId: newTaskWorkflow.id },
      }),
    );
    await check({ ...network, db, repoPath, runnerId, workspaceId, taskId });
  } finally {
    db.close();
  }
};

const attachSecondRunner = async ({ connect, server, workspaceId, root }: TaskFixture) => {
  const runner = await connect("beta");
  const { runnerId } = runner;
  const repoPath = await createCheckout(join(root, "second"));
  await run(attachFolder(server, workspaceId, runnerId, repoPath));
  return runner;
};

test.each(["unchanged", "edited", "changed after commit"] as const)(
  "moves an assigned task over outbound runner sockets when the source is %s",
  (state) =>
    withTask(async (fixture) => {
      const { db, workspaceId, runnerId, taskId, repoPath, server, root, eventBus } = fixture;
      const { runnerId: targetRunnerId } = await attachSecondRunner(fixture);
      const owner = { kind: "task" as const, workspaceId, taskId };
      db.query("UPDATE tasks SET runner_id=? WHERE workspace_id=? AND id=?").run(
        runnerId,
        workspaceId,
        taskId,
      );
      const source = join(root, "alpha", "worktrees", workspaceId, taskId);
      addGitWorktree(repoPath, source, "odt/" + taskId);
      writeFileSync(join(source, "pending.txt"), "unsaved");
      const choice = { ...owner, targetRunnerId, profiles: [], replacements: [] };
      const review = await run(server.dispatch("runner_transfer_review", choice));
      expect(review.blockers).toEqual([]);
      expect(review.reviewKey).toBeTruthy();
      const alias = join(root, "alias");
      symlinkSync(source, alias, "junction");
      const writes: Promise<string>[] = [];
      const done = Promise.withResolvers<void>();
      const phases: string[] = [];
      let cleanupFailure: { cause: string; remaining: string[] } | undefined;
      const stop = eventBus.subscribe("openducktor://runner-transfers-updated", ({ payload }) => {
        const move = payload.moves[0];
        if (!move) {
          done.resolve();
          return;
        }
        if (state === "unchanged" && move.phase === "preparing" && !writes.length) {
          writes.push(
            refusal(
              server.dispatch("task_direct_merge", {
                workspaceId,
                taskId,
                input: {
                  expected: {
                    taskStatus: "human_review",
                    sourceBranch: "odt/" + taskId,
                    targetBranch: { branch: "main" },
                  },
                  mergeMethod: "merge_commit",
                  removeWorktree: true,
                },
              }),
            ),
            refusal(
              server.dispatch("task_pull_request_upsert", {
                workspaceId,
                taskId,
                input: { title: "Approve", body: "Review" },
              }),
            ),
            refusal(
              server.dispatch("git_commit_all", {
                runnerId,
                workspaceId,
                workingDir: alias,
                message: "Blocked",
              }),
            ),
            refusal(
              server.dispatch("filesystem_write_text_file", {
                runnerId,
                rootPath: source,
                relativePath: "pending.txt",
                contents: "Blocked",
                revision: "old",
              }),
            ),
          );
        }
        if (state === "changed after commit" && move.decision === "committed") {
          if (!phases.includes("committed"))
            writeFileSync(join(source, "pending.txt"), "after commit");
          const sourceCleanup = move.cleanup.find((item) => item.runnerId === runnerId);
          if (sourceCleanup?.problem) {
            cleanupFailure = {
              cause: sourceCleanup.problem.cause,
              remaining: sourceCleanup.remaining,
            };
            done.resolve();
            return;
          }
        }
        if (state === "edited" && move.phase === "moving" && !move.decision)
          writeFileSync(join(source, "pending.txt"), "late edit");
        if (state === "edited" && move.decision === "failed") {
          if (!move.cleanup.length) done.resolve();
          if (move.cleanup.some((c) => c.problem)) done.reject(new Error(JSON.stringify(move)));
          return;
        }
        if (move.problem || move.cleanup.some((c) => c.problem))
          done.reject(new Error(JSON.stringify(move)));
        phases.push(move.decision ?? move.phase);
      });
      try {
        await run(
          server.dispatch("runner_transfer_start", { ...choice, reviewKey: review.reviewKey! }),
        );
        await done.promise;
        if (state === "unchanged")
          expect(await Promise.all(writes)).toEqual([
            expect.stringContaining("Cancel the move"),
            expect.stringContaining("Cancel the move"),
            expect.stringContaining("moving"),
            expect.stringContaining("moving"),
          ]);
        if (state === "edited") {
          expect(phases).not.toContain("committed");
          expect(readFileSync(join(source, "pending.txt"), "utf8")).toBe("late edit");
          expect(existsSync(review.worktree!.targetDirectory)).toBe(false);
          expect(
            db
              .query("SELECT runner_id FROM tasks WHERE workspace_id=? AND id=?")
              .get(workspaceId, taskId),
          ).toEqual({ runner_id: runnerId });
          return;
        }
        expect(phases).toContain("committed");
        expect(readFileSync(join(review.worktree!.targetDirectory, "pending.txt"), "utf8")).toBe(
          "unsaved",
        );
        if (state === "changed after commit") {
          expect(readFileSync(join(source, "pending.txt"), "utf8")).toBe("after commit");
          expect(cleanupFailure?.cause).toContain("captured state");
          expect(cleanupFailure?.remaining).toEqual(expect.arrayContaining(["worktree", "branch"]));
        } else expect(existsSync(source)).toBe(false);
        expect(
          db
            .query("SELECT runner_id FROM tasks WHERE workspace_id=? AND id=?")
            .get(workspaceId, taskId),
        ).toEqual({ runner_id: targetRunnerId });
      } finally {
        stop();
      }
    }),
  20000,
);

test(
  "a server can change its own task records while the assigned runner is offline",
  () =>
    withTask(async ({ db, workspaceId, taskId, runnerId, server, controller, wait, repoPath }) => {
      const task = { workspaceId, taskId };
      const identity = {
        runnerId,
        externalSessionId: "first",
        runtimeKind: "codex",
        workingDirectory: repoPath,
      };
      db.query(
        "UPDATE tasks SET runner_id=?, status='human_review' WHERE workspace_id=? AND id=?",
      ).run(runnerId, workspaceId, taskId);
      db.query(`INSERT INTO task_sessions(
        workspace_id, task_id, position, external_session_id, role, started_at_ms,
        runtime_kind, runtime_profile_id, runner_id, working_directory
      ) VALUES (?, ?, 0, 'first', 'build', 1, 'codex', 'codex', ?, ?)`).run(
        workspaceId,
        taskId,
        runnerId,
        repoPath,
      );
      db.query(`INSERT INTO task_pull_requests(
        workspace_id, task_id, provider_id, number, url, state, created_at_ms, updated_at_ms
      ) VALUES (?, ?, 'github', 17, 'https://github.com/acme/demo/pull/17', 'open', 1, 1)`).run(
        workspaceId,
        taskId,
      );
      const review = await run(
        server.dispatch("runner_transfer_review", { ...task, kind: "task" }),
      );
      expect(
        review.blockers.some((b) => b.subject.includes("first") && b.cause.includes("codex")),
      ).toBe(true);
      expect(review.reviewKey).toBeNull();
      await run(controller.disable());
      await wait(runnerId, "offline");
      const worktree = server.dispatch("task_worktree_get", {
        workspaceId: ` ${workspaceId} `,
        taskId: ` ${taskId} `,
      });
      expect(await run(Effect.flip(worktree))).toMatchObject({
        details: { hostInvokeFailure: { runnerFailure: { kind: "runner_offline", runnerId } } },
      });
      expect(
        await run(Stream.runHead(server.notificationStream.subscribe({ cursor: null }))),
      ).toMatchObject({ value: { type: "attached", health: [] } });
      expect(
        await run(
          server.dispatch("notification_publish_action", {
            workspaceId,
            occurrenceId: "offline-launch",
            kind: "agent.session_error",
            repositoryLabel: "Demo",
            status: "Launch failed",
            navigationTarget: { type: "agent_studio_task", ...task },
          }),
        ),
      ).toMatchObject({ occurrence: { workspaceId, status: "Launch failed" } });
      expect(await run(server.dispatch("pull_request_review_context_get", task))).toMatchObject({
        status: "unavailable",
        providerId: "github",
      });
      expect(await run(server.dispatch("task_pull_request_unlink", task))).toBe(true);
      expect(await run(server.dispatch("pull_request_review_context_get", task))).toMatchObject({
        status: "no_pull_request",
      });
      expect(await run(server.dispatch("agent_sessions_list", task))).toMatchObject([identity]);
      expect(
        await run(
          server.dispatch("task_apply_event", { ...task, eventId: "human-request-changes" }),
        ),
      ).toMatchObject({ status: "in_progress", runnerId });
      const reset = server.dispatch("task_apply_event", {
        ...task,
        eventId: "reset-implementation",
        operationId: crypto.randomUUID(),
      });
      expect(await run(Effect.flip(reset))).toMatchObject({
        details: {
          hostInvokeFailure: {
            kind: "runner",
            runnerFailure: { kind: "runner_offline", runnerId },
          },
        },
      });
      expect(await run(server.dispatch("tasks_list_all", { workspaceId }))).toMatchObject([
        { status: "in_progress", runnerId },
      ]);
    }),
  10000,
);

test(
  "a second checkout cannot serve nested references to another runner's task or session",
  () =>
    withTask(async (fixture) => {
      const { db, server, workspaceId, taskId, repoPath, runnerId: owner } = fixture;
      const { runnerId } = await attachSecondRunner(fixture);
      db.query("UPDATE tasks SET runner_id=? WHERE workspace_id=? AND id=?").run(
        owner,
        workspaceId,
        taskId,
      );
      db.query(`INSERT INTO workspace_sessions(
        workspace_id, id, runtime_kind, runtime_profile_id, runner_id, external_session_id,
        execution_kind, working_directory, created_at_ms, updated_at_ms
      ) VALUES (?, 'chat', 'opencode', 'opencode', ?, 'native', 'local_repo_root', ?, 1, 1)`).run(
        workspaceId,
        owner,
        repoPath,
      );
      const session = { workspaceId, sessionId: "chat" };
      const requests: ReturnType<typeof server.dispatch>[] = [
        server.dispatch("session_mcp_options", {
          runnerId,
          input: {
            runnerId,
            runtimeKind: "codex",
            workspace: { workspaceId },
            target: { taskId, role: "build" },
          },
        }),
        server.dispatch("agent_runtime_load_session_history", {
          runnerId,
          input: {
            runnerId,
            workspaceId,
            workingDirectory: repoPath,
            externalSessionId: "task-native",
            runtimeKind: "opencode",
            runtimePolicy: { kind: "opencode" },
            sessionScope: { kind: "workflow", workspaceId, taskId: ` ${taskId} `, role: "build" },
          },
        }),
        server.dispatch("browser_tab_open", {
          runnerId,
          owner: { kind: "workspace_session", ...session },
          tabId: crypto.randomUUID(),
          address: null,
        }),
        server.dispatch("filesystem_read_text_file", {
          runnerId,
          rootPath: repoPath,
          relativePath: "README.md",
          scope: { kind: "chat", session },
        }),
      ];
      for (const request of requests) {
        expect(await run(Effect.flip(request))).toMatchObject({
          details: {
            hostInvokeFailure: {
              kind: "runner",
              runnerFailure: { kind: "runner_mismatch", runnerId: owner },
            },
          },
        });
      }
    }),
  10000,
);

test.each(["assigned", "pending"] as const)(
  "the reset implementation effect uses the %s checkout with two runners",
  (placement) =>
    withTask(async (fixture) => {
      const { db, server, workspaceId, taskId, runnerId } = fixture;
      await attachSecondRunner(fixture);
      db.query(
        "UPDATE tasks SET runner_id=?,pending_runner_id=?,status='in_progress' WHERE workspace_id=? AND id=?",
      ).run(
        placement === "assigned" ? runnerId : null,
        placement === "pending" ? runnerId : null,
        workspaceId,
        taskId,
      );
      expect(
        await run(
          server.dispatch("task_apply_event", {
            workspaceId,
            taskId,
            eventId: "reset-implementation",
            operationId: crypto.randomUUID(),
          }),
        ),
      ).toMatchObject({
        status: "open",
        runnerId: placement === "assigned" ? runnerId : null,
        pendingRunnerId: null,
      });
    }),
  10000,
);

test(
  "a reset removes the worktree of a pending start and releases its runner",
  () =>
    withTask(async ({ db, server, workspaceId, taskId, runnerId, root, repoPath }) => {
      db.query("UPDATE tasks SET pending_runner_id=? WHERE workspace_id=? AND id=?").run(
        runnerId,
        workspaceId,
        taskId,
      );
      const worktree = join(root, "alpha", "worktrees", workspaceId, taskId);
      const task = { workspaceId, taskId };
      addGitWorktree(repoPath, worktree, `odt/${taskId}`);
      expect(await run(server.dispatch("task_worktree_get", task))).toMatchObject({
        workingDirectory: worktree,
      });
      await run(server.dispatch("task_reset", { ...task, operationId: crypto.randomUUID() }));
      expect(existsSync(worktree)).toBe(false);
      expect(await run(server.dispatch("tasks_list_all", { workspaceId }))).toMatchObject([
        { status: "open", pendingRunnerId: null, runnerId: null },
      ]);
    }),
  10000,
);

test(
  "deleting an unassigned task closes its browser tabs on each online checkout",
  () =>
    withTask(async (fixture) => {
      const { server, workspaceId, taskId } = fixture;
      const runners = [fixture.runnerId, (await attachSecondRunner(fixture)).runnerId];
      const owner = { kind: "task" as const, workspaceId, taskId };
      for (const runnerId of runners) {
        const tabId = crypto.randomUUID();
        expect(
          await run(server.dispatch("browser_tab_open", { runnerId, owner, tabId, address: null })),
        ).toMatchObject({ tabId, owner });
      }
      expect(
        await run(
          server.dispatch("task_delete", { workspaceId, taskId, operationId: crypto.randomUUID() }),
        ),
      ).toEqual({ ok: true });
      for (const runnerId of runners) {
        expect(await run(server.dispatch("browser_tabs_list", { runnerId }))).toEqual({ tabs: [] });
      }
    }),
  10000,
);

test(
  "implicit checkout and settings selection count offline runners but exclude revoked ones",
  () =>
    withTask(async (fixture) => {
      const { server, wait, workspaceId, runnerId, repoPath } = fixture;
      execFileSync(
        gitFixtureCommand,
        ["remote", "add", "origin", "https://github.com/acme/demo.git"],
        { cwd: repoPath, env: gitFixtureEnv },
      );
      const second = await attachSecondRunner(fixture);
      const settings = () => run(server.dispatch("workspace_get_settings_snapshot", {}));
      const detect = () => server.dispatch("workspace_detect_github_repository", { workspaceId });
      await run(second.dispose());
      await wait(second.runnerId, "offline");
      expect((await settings()).runtimeProfiles).toEqual([]);
      expect(await refusal(detect())).toContain("Select an online runner");
      await run(server.runners.api.revoke(second.runnerId));
      await wait(second.runnerId, "revoked");
      const expected = await run(
        server.dispatch("workspace_get_settings_snapshot", { targetRunnerId: runnerId }),
      );
      expect(expected.runtimeProfiles?.length).toBeGreaterThan(0);
      expect((await settings()).runtimeProfiles).toEqual(expected.runtimeProfiles);
      expect(await run(detect())).toEqual({ host: "github.com", owner: "acme", name: "demo" });
      const explicit = server.dispatch("workspace_detect_github_repository", {
        workspaceId,
        targetRunnerId: second.runnerId,
      });
      expect(await refusal(explicit)).toContain("revoked");
    }),
  10000,
);

test(
  "provider reads use the saved server configuration with multiple, offline or no checkouts",
  () =>
    withTask(async (fixture) => {
      const { db, server, workspaceId, taskId, runnerId, wait, controller } = fixture;
      const { runnerId: secondRunnerId } = await attachSecondRunner(fixture);
      const repository: AzureDevOpsRepository = {
        providerId: "azure_devops",
        deployment: "server",
        serviceUrl: "https://ado.example.test/installation",
        organization: "DefaultCollection",
        project: "Desktop",
        name: "app",
      };
      const old = await run(server.dispatch("workspace_get_settings_snapshot", {}));
      const config = structuredClone(old);
      config.workspaces[workspaceId]!.git = {
        provider: { id: "azure_devops", enabled: true, autoDetected: false, repository },
      };
      expect(
        await run(
          server.dispatch("workspace_save_settings_snapshot", {
            snapshot: diffSettingsSnapshot(old, config),
          }),
        ),
      ).toMatchObject({ type: "saved" });
      const check = async () => {
        expect(
          await run(
            server.dispatch("workspace_get_azure_devops_connection", { workspaceId, repository }),
          ),
        ).toMatchObject({ status: "disconnected" });
        const areas = await run(
          Effect.flip(server.dispatch("azure_area_paths_list", { workspaceId })),
        );
        expect(areas.message).toContain("Connect to Azure DevOps");
        expect(
          await run(server.dispatch("pull_request_review_context_get", { workspaceId, taskId })),
        ).toMatchObject({ status: "no_pull_request" });
      };
      await check();
      // This repository uses Azure DevOps Server. The provider can reject cloud sign-in locally.
      const signIn = server.dispatch("workspace_start_azure_devops_sign_in", {
        workspaceId,
        repository,
        targetRunnerId: secondRunnerId,
      });
      expect(await refusal(signIn)).toContain("only for Azure DevOps Services");
      await run(controller.disable());
      await wait(runnerId, "offline");
      await wait(secondRunnerId, "offline");
      const selected = { workspaceId, targetRunnerId: runnerId };
      expect(await refusal(server.dispatch("azure_area_paths_list", selected))).toContain(
        "offline",
      );
      expect(
        await refusal(
          server.dispatch("workspace_get_azure_devops_connection", { ...selected, repository }),
        ),
      ).toContain("offline");
      db.query("DELETE FROM workspace_runners WHERE runner_id = ?").run(secondRunnerId);
      await check();
      db.query("DELETE FROM workspace_runners WHERE workspace_id = ?").run(workspaceId);
      await check();
    }),
  10000,
);

test(
  "a workspace checkout protects an assigned task worktree without session rows",
  () =>
    withTask(async (fixture) => {
      const { db, workspaceId, runnerId, taskId, repoPath, server, root } = fixture;
      const { runnerId: targetRunnerId } = await attachSecondRunner(fixture);
      db.query("UPDATE tasks SET runner_id=? WHERE workspace_id=? AND id=?").run(
        runnerId,
        workspaceId,
        taskId,
      );
      const source = join(root, "alpha", "worktrees", workspaceId, taskId);
      addGitWorktree(repoPath, source, "odt/" + taskId);
      const setup = await run(
        server.dispatch("workspace_provider_setup_begin", {
          runnerId,
          kind: "folder",
          repoPath: source,
        }),
      );
      await run(
        server.dispatch("workspace_provider_setup_commit", {
          setupId: setup.setupId,
          revision: setup.revision,
          workspaceId: "other",
          workspaceName: "Other",
          defaultTargetBranch: { branch: "main" },
          agentDefaults: {},
        }),
      );
      const review = await run(
        server.dispatch("runner_transfer_review", {
          kind: "task",
          workspaceId,
          taskId,
          targetRunnerId,
        }),
      );
      expect(review.worktree?.removeSourceWorktree).toBe(false);
      expect(review.reviewKey).toBeNull();
      expect(review.blockers.map((b) => b.cause)).toContain("Other work uses the task folder.");
    }),
  20000,
);
