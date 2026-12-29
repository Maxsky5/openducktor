import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { Effect } from "effect";
import { repositoryWorkflowId } from "@openducktor/contracts";
import { writeRepositoryWorkflow } from "../../host/src/test-support/repository-workflow-file";
import {
  attachFolder,
  createCheckout,
  createRunnerFixture,
  refusal,
  register,
} from "./runner-network.test-support";

const run = Effect.runPromise;

// Each test opens a real server, migrates isolated stores and runs Git on one or two WebSocket runners.
test("setup and attachment require a Git checkout root on the selected runner", async () => {
  const { root, server, connect } = await createRunnerFixture();
  const { runnerId } = await connect("alpha");
  const folder = await createCheckout(join(root, "repo"));
  const repoPath = join(folder, "nested");
  await mkdir(repoPath);
  const source = { kind: "folder" as const, repoPath };
  const setup = await run(
    Effect.result(server.dispatch("workspace_provider_setup_begin", { runnerId, ...source })),
  );
  const workspaceId = await register(server, runnerId, folder);
  const other = await connect("beta");
  const attach = await run(
    Effect.result(
      server.dispatch("workspace_checkout_attach", {
        workspaceId,
        runnerId: other.runnerId,
        source,
      }),
    ),
  );
  for (const result of [setup, attach])
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { message: expect.stringContaining("repository root") },
    });
  expect(await run(server.runners.registry.listBindings())).toEqual([{ workspaceId, runnerId }]);
}, 10000);

test("reopening checks each available checkout and retains offline and absent bindings", async () => {
  const { root, server, wait, controller, connect } = await createRunnerFixture();
  const db = new Database(join(root, "server", "database.sqlite"), { readwrite: true });
  try {
    const { runnerId } = await connect("alpha");
    const repoPath = await createCheckout(join(root, "repo"));
    // The server reads the live sessions of a new or reopened checkout in the background. A close
    // refuses that read, so the test waits for its end.
    const nextRefresh = async (id: string) => {
      const { link } = await run(server.runners.registry.resolve({ runnerId: id }));
      const { promise, resolve } = Promise.withResolvers<void>();
      const { invoke } = link.runner;
      link.runner.invoke = (name, args, options) =>
        invoke(name, args, options).pipe(
          Effect.tap(() => Effect.sync(() => name === "live.refresh" && resolve())),
        );
      return { promise };
    };
    const registered = await nextRefresh(runnerId);
    const workspaceId = await register(server, runnerId, repoPath);
    await registered.promise;
    const close = () => run(server.dispatch("workspace_close", { workspaceId }));
    const reopen = async () =>
      (await run(server.dispatch("workspace_reopen", { workspaceId }))).openWorkspaces[0];
    const other = await connect("beta");
    const attached = [await nextRefresh(runnerId), await nextRefresh(other.runnerId)];
    await run(attachFolder(server, workspaceId, other.runnerId, repoPath));
    for (const { promise } of attached) await promise;
    await close();
    const reopened = [await nextRefresh(runnerId), await nextRefresh(other.runnerId)];
    expect((await reopen())?.checkouts).toHaveLength(2);
    for (const { promise } of reopened) await promise;
    await close();
    await run(controller.disable());
    await wait(runnerId, "offline");
    await wait(other.runnerId, "offline");
    db.query("DELETE FROM workspace_runners WHERE runner_id = ?").run(other.runnerId);
    expect((await reopen())?.checkouts).toEqual([{ runnerId, checkout: null }]);
    db.query("DELETE FROM workspace_runners WHERE workspace_id = ?").run(workspaceId);
    await close();
    expect((await reopen())?.checkouts).toEqual([]);
    await run(server.dispatch("workspace_remove", { workspaceId, removeTaskWorktrees: true }));
    expect(await run(server.dispatch("workspace_list", {}))).toEqual([]);
  } finally {
    db.close();
  }
}, 10000);

test("an offline sole runner does not own server reads, setup cleanup, or unassigned task actions", async () => {
  const { root, server, wait, controller, connect } = await createRunnerFixture();
  const { runnerId } = await connect("alpha");
  const folder = await createCheckout(join(root, "repo"));
  const workspaceId = await register(server, runnerId, folder);
  const second = await createCheckout(join(root, "another"));
  const { setupId } = await run(
    server.dispatch("workspace_provider_setup_begin", {
      runnerId,
      kind: "folder",
      repoPath: second,
    }),
  );
  await run(controller.disable());
  await wait(runnerId, "offline");
  expect(
    await run(server.dispatch("workspace_provider_setup_progress", { setupId })),
  ).toMatchObject({ setupId, runnerId });
  await run(server.dispatch("workspace_provider_setup_discard", { setupId }));
  expect(
    (await run(Effect.flip(server.dispatch("workspace_provider_setup_progress", { setupId }))))
      .message,
  ).toContain("not found");
  expect(await run(server.dispatch("autopilot_state_read", { workspaceId }))).toMatchObject({
    outcomes: [],
  });
  expect(
    await run(server.dispatch("autopilot_recovery_claim", { workspaceId, outcomeId: "missing" })),
  ).toEqual({ claimed: false });
  expect(await run(server.dispatch("workspace_get_repo_config", { workspaceId }))).toMatchObject({
    workspaceId,
    checkouts: [],
  });
  expect(
    await refusal(
      server.dispatch("workspace_get_repo_config", { workspaceId, targetRunnerId: runnerId }),
    ),
  ).toContain("offline");
  for (const [edit, environment] of [
    [{ type: "set", value: "" }, { MODE: "" }],
    [{ type: "clear" }, {}],
  ] as const) {
    const snapshot = { workspaces: { [workspaceId]: { environment: { MODE: edit } } } };
    expect(
      await run(server.dispatch("workspace_save_settings_snapshot", { snapshot })),
    ).toMatchObject({ type: "saved" });
    expect(
      (await run(server.dispatch("workspace_get_repo_config", { workspaceId }))).environment,
    ).toEqual(environment);
  }

  const search = { workspaceId, query: { kind: "recent" as const } };
  expect(
    await run(server.dispatch("workspace_get_git_provider_context", { workspaceId })),
  ).toBeNull();
  for (const read of [
    server.dispatch("issue_items_list", { workspaceId, search: "" }),
    server.dispatch("repo_pull_requests_search", search),
  ])
    expect(await refusal(read)).toContain("No Git provider is configured");
  expect(await run(server.dispatch("repo_pull_request_sync", { workspaceId }))).toMatchObject({
    ok: false,
    reason: "not_configured",
  });
  expect(await run(server.dispatch("task_merge_status_get", { workspaceId }))).toMatchObject({
    workspaceId,
    tasks: [],
  });
  // An explicit checkout still needs its runner.
  for (const read of [
    server.dispatch("workspace_get_git_provider_context", {
      workspaceId,
      targetRunnerId: runnerId,
    }),
    server.dispatch("repo_pull_requests_search", { ...search, targetRunnerId: runnerId }),
  ])
    expect(await refusal(read)).toContain("offline");

  const { newTaskWorkflow } = await run(server.dispatch("workspace_workflow_get", { workspaceId }));
  // A custom workflow can run a reset event before the task has ever opened a checkout.
  const { workflowId } = await run(
    server.dispatch("workflow_create", { from: newTaskWorkflow.id, name: "Task actions" }),
  );
  const { document } = await run(server.dispatch("workflow_document_get", { workflowId }));
  const eventId = "reset-implementation";
  document.definition.events.find((event) => event.id === eventId)!.from.push("open");
  await run(server.dispatch("workflow_draft_save", { workflowId, document }));
  await run(server.dispatch("workflow_publish", { workflowId, moveTasks: [] }));

  const { id: taskId } = await run(
    server.dispatch("task_create", {
      workspaceId,
      input: {
        issueType: "task",
        title: "Server work",
        priority: 2,
        workflowId,
      },
    }),
  );
  const selected = { workspaceId, taskId };
  const batch = { workspaceId, taskIds: [taskId] };
  expect(await run(server.dispatch("agent_sessions_list_for_tasks", batch))).toEqual([
    { taskId, agentSessions: [] },
  ]);
  expect(await run(server.dispatch("task_worktree_get", selected))).toBeNull();
  expect(await run(server.dispatch("task_worktree_cleanup_impact_get", selected))).toMatchObject({
    worktreePaths: [],
    branchNames: [],
  });
  expect(
    await run(server.dispatch("task_stop_impact_get", { ...batch, operation: "delete" })),
  ).toEqual({ stoppableSessionCount: 0, removedWorktreeCount: 0 });
  expect(
    await run(server.dispatch("task_worktree_owners_get", { ...batch, operation: "close" })),
  ).toMatchObject({ owners: { tasks: [], chats: [] } });
  const tracked = () => ({ ...selected, operationId: crypto.randomUUID() });
  expect(await run(server.dispatch("task_apply_event", { ...tracked(), eventId }))).toMatchObject({
    status: "open",
  });
  expect(await run(server.dispatch("task_reset", tracked()))).toMatchObject({ status: "open" });
  expect(
    await run(server.dispatch("task_close", { ...tracked(), removeWorktree: true })),
  ).toMatchObject({ status: "closed" });
  expect(await run(server.dispatch("task_worktree_remove", tracked()))).toBeUndefined();
  expect(await run(server.dispatch("task_delete", tracked()))).toEqual({ ok: true });
}, 10000);

test("cleanup previews follow the saved owners in a batch and report the unavailable runner", async () => {
  const { root, server, wait, connect } = await createRunnerFixture();
  const db = new Database(join(root, "server", "database.sqlite"), { readwrite: true });
  try {
    const start = async (name: string) => {
      const runner = await connect(name);
      const repoPath = await createCheckout(join(root, "repo-" + name));
      return { repoPath, runner };
    };
    const a = await start("alpha");
    const workspaceId = await register(server, a.runner.runnerId, a.repoPath);
    const b = await start("beta");
    const runnerId = b.runner.runnerId;
    await run(attachFolder(server, workspaceId, runnerId, b.repoPath));
    const { newTaskWorkflow } = await run(
      server.dispatch("workspace_workflow_get", { workspaceId }),
    );
    const createTask = async (title: string, owner?: string) => {
      const { id } = await run(
        server.dispatch("task_create", {
          workspaceId,
          input: { issueType: "task", title, priority: 2, workflowId: newTaskWorkflow.id },
        }),
      );
      if (owner)
        db.query("UPDATE tasks SET runner_id=? WHERE workspace_id=? AND id=?").run(
          owner,
          workspaceId,
          id,
        );
      return id;
    };
    const first = await createTask("First", a.runner.runnerId);
    const second = await createTask("Second", runnerId);
    const unassigned = await createTask("Unassigned");
    const batch = { workspaceId, taskIds: [first, second, unassigned] };
    const stop = () => server.dispatch("task_stop_impact_get", { ...batch, operation: "delete" });
    const owners = () =>
      server.dispatch("task_worktree_owners_get", { ...batch, operation: "close" });
    expect(await run(stop())).toEqual({ stoppableSessionCount: 0, removedWorktreeCount: 0 });
    expect(await run(owners())).toMatchObject({ owners: { tasks: [], chats: [] } });
    await run(b.runner.dispose());
    await wait(runnerId, "offline");
    expect(
      (await run(Effect.flip(server.dispatch("task_delete", { workspaceId, taskId: second }))))
        .message,
    ).toContain("offline");
    expect(await refusal(stop())).toContain("offline");
    await run(server.runners.api.revoke(runnerId));
    for (const result of [await run(Effect.flip(stop())), await run(Effect.flip(owners()))])
      expect(result.message).toContain("revoked");
    batch.taskIds = [first, unassigned];
    expect(await run(stop())).toEqual({ stoppableSessionCount: 0, removedWorktreeCount: 0 });
  } finally {
    db.close();
  }
}, 10000);

test("the board of an only remote checkout never waits on its runner, which still supplies its workflows", async () => {
  const { root, server, connect } = await createRunnerFixture();
  const { runnerId } = await connect("alpha");
  const repoPath = await createCheckout(join(root, "repo"));
  await writeRepositoryWorkflow(repoPath);
  const workspaceId = await register(server, runnerId, repoPath);
  const scope = { workspaceId, runnerId };
  const review = await run(server.dispatch("workspace_get_shared_repo_settings", scope));
  await run(
    server.dispatch("workspace_set_shared_repo_settings_trust", {
      ...scope,
      expectedRepoPath: repoPath,
      decision: {
        kind: "trust",
        reviewRevision: review.reviewRevision,
        commandsDigest: review.commands.digest,
      },
    }),
  );
  const { link } = await run(server.runners.registry.resolve({ runnerId }));
  const { invoke } = link.runner;
  const calls: string[] = [];
  link.runner.invoke = (name, args, options) => {
    calls.push(name);
    return invoke(name, args, options);
  };
  const workflowId = repositoryWorkflowId(workspaceId, "design-flow");
  const board = await run(server.dispatch("workspace_workflow_get", { workspaceId }));
  expect(board.newTaskWorkflows.map(({ id }) => id)).not.toContain(workflowId);
  expect(calls).toEqual([]);
  const target = { workspaceId, targetRunnerId: runnerId };
  const form = await run(server.dispatch("workspace_workflow_get", target));
  expect(form.repositorySources?.[workflowId]?.runnerId).toBe(runnerId);
}, 10000);
