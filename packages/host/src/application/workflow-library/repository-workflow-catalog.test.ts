import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { repositoryRoleId, repositoryWorkflowId } from "@openducktor/contracts";
import {
  builtinWorkflowDocument,
  compileWorkflowCatalog,
  nextVersionDocument,
  roleFromInput,
} from "@openducktor/workflows";
import { Effect } from "effect";
import { createRepositoryFilesAdapter } from "../../adapters/filesystem/repository-files-adapter";
import {
  createSqliteTaskStoreHarness,
  type SqliteTaskStoreTestHarness,
} from "../../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteWorkspaceWorkflows } from "../../adapters/sqlite/sqlite-workspace-workflows";
import type {
  TaskWorkflowVersionCache,
  WorkspaceWorkflowPort,
} from "../../ports/task-workflow-port";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { assignmentOf, createTaskWorkflowVersionCache } from "../tasks/task-workflows";
import { withRepositoryWorkflows } from "./repository-workflow-catalog";
import { exportWorkflowFile } from "./workflow-file-codec";
import { runOnTestRunner } from "../../test-support/test-runner";

const run = runOnTestRunner;

let checkout: string;
let harness: SqliteTaskStoreTestHarness;
let cache: TaskWorkflowVersionCache;
let trusted: boolean;
let workflows: WorkspaceWorkflowPort;

beforeEach(async () => {
  checkout = await realpath(await mkdtemp(path.join(tmpdir(), "odt-repository-catalog-")));
  await mkdir(path.join(checkout, ".openducktor/workflows"), { recursive: true });
  cache = createTaskWorkflowVersionCache();
  harness = await createSqliteTaskStoreHarness({ taskWorkflows: cache, repoPath: checkout });
  trusted = true;
  const config = repoConfigFixture({
    workspaceId: harness.workspaceId,
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: checkout } }],
  });
  workflows = withRepositoryWorkflows(
    createSqliteWorkspaceWorkflows({
      withDatabase: harness.contextProvider,
      withHostDatabase: harness.withHostDatabase,
      databasePath: harness.databasePath,
      cache,
      hostInstanceId: "host-a",
    }),
    {
      settingsConfig: {
        readRepoConfig: () => Effect.succeed(config),
      },
      checkouts: {
        read: () =>
          Effect.succeed({ workspaceId: "repo", repoPath: checkout, worktreeBasePath: null }),
        readTrust: () =>
          Effect.succeed(trusted ? { repoPath: checkout, commandsDigest: null } : null),
      },
      repositoryFiles: createRepositoryFilesAdapter(),
    },
  );
});

afterEach(async () => {
  await harness.cleanup();
  await rm(checkout, { recursive: true, force: true });
});

const writeWorkflow = async (label: string) => {
  const document = builtinWorkflowDocument();
  document.definition.id = "design-flow";
  document.definition.label = label;
  document.definition.roles.push({ id: "designer", writes: [] });
  const designer = roleFromInput({
    id: "designer",
    label: "Designer",
    tools: [],
    workspaceAccess: "read",
    runtimeScopes: ["workspace"],
    instructions: "Design.",
  });
  await writeFile(
    path.join(checkout, ".openducktor/workflows/design-flow.workflow.yaml"),
    exportWorkflowFile(nextVersionDocument(document, [], 1), [designer]).text,
  );
};

const workflowId = () => repositoryWorkflowId(harness.workspaceId, "design-flow");
const reviewed = async () => {
  const context = await run(workflows.context(harness.scope));
  return context.repositorySources![workflowId()]!;
};
const designerId = () => repositoryRoleId(harness.workspaceId, "design-flow", "designer");

describe("withRepositoryWorkflows", () => {
  test("requires an explicit runner and a current reviewed file for each new task", async () => {
    await writeWorkflow("Original");
    const source = await reviewed();
    expect(source.runnerId).toBe(TEST_RUNNER_ID);
    await expect(run(workflows.newTaskWorkflow(harness.scope, workflowId()))).rejects.toThrow(
      "Choose the trusted runner",
    );
    await expect(
      run(workflows.newTaskWorkflow(harness.scope, workflowId(), { ...source, runnerId: "other" })),
    ).rejects.toThrow("Choose the trusted runner");
    await writeWorkflow("Modified");
    await expect(
      run(workflows.newTaskWorkflow(harness.scope, workflowId(), source)),
    ).rejects.toThrow("bundled roles changed");
    expect(
      (await run(workflows.newTaskWorkflow(harness.scope, workflowId(), await reviewed())))
        .definition.label,
    ).toBe("Modified");
  });
  test("a context read without a runner offers only the host workflows", async () => {
    await writeWorkflow("Design flow");
    const context = await Effect.runPromise(workflows.context(harness.scope));
    expect(context.newTaskWorkflows.map(({ id }) => id)).toEqual(["openducktor-spec-plan-build"]);
    expect(context.repositoryIssues).toBeUndefined();
  });
  test("a trusted checkout offers its workflow files after the host workflows", async () => {
    await writeWorkflow("Design flow");
    const context = await run(workflows.context(harness.scope));
    expect(context.newTaskWorkflows.at(-1)).toEqual({ id: workflowId(), revision: 1 });
    expect(context.newTaskWorkflow.id).toBe("openducktor-spec-plan-build");

    const owners = await run(workflows.settingsOwners());
    expect(owners.latest.map(({ reference }) => reference.id)).toContain(workflowId());
    expect(owners.roles.map(({ id }) => id)).toContain(designerId());
  });

  test("the catalog gives a repository version its origin and bundled roles", async () => {
    await writeWorkflow("Design flow");
    await run(workflows.context(harness.scope));
    const catalog = await run(workflows.catalog());
    const descriptor = catalog.workflows.find(({ definition }) => definition.id === workflowId());
    expect(descriptor?.bundledRoles?.map(({ id }) => id)).toEqual([designerId()]);
    expect(descriptor?.origin).toEqual({
      kind: "repository",
      workspaceId: harness.workspaceId,
      authoredWorkflowId: "design-flow",
    });
    // An older client drops the bundled roles and finds them in the role catalog.
    expect(catalog.roles.filter(({ id }) => id === designerId())).toHaveLength(1);
    expect(() =>
      compileWorkflowCatalog({
        ...catalog,
        workflows: catalog.workflows.map(({ definition, templates }) => ({
          definition,
          templates,
        })),
      }),
    ).not.toThrow();
  });

  test("a task keeps its version after the file changes, and the next read admits the new content", async () => {
    await writeWorkflow("Design flow");
    const first = await run(
      workflows.newTaskWorkflow(harness.scope, workflowId(), await reviewed()),
    );
    expect(first.reference).toEqual({ id: workflowId(), revision: 1 });
    const task = await run(
      harness.store.createTask({
        ...harness.scope,
        task: { title: "Shared", issueType: "feature", priority: 2 },
        workflow: assignmentOf(first),
        status: "open",
      }),
    );
    // Unchanged content stores no new version.
    expect((await run(workflows.context(harness.scope))).newTaskWorkflows.at(-1)).toEqual({
      id: workflowId(),
      revision: 1,
    });

    await writeWorkflow("Design flow v2");
    const context = await run(workflows.context(harness.scope));
    expect(context.newTaskWorkflows.at(-1)).toEqual({ id: workflowId(), revision: 2 });
    expect(context.workflows).toContainEqual({ id: workflowId(), revision: 1 });

    const read = await run(harness.store.getTask({ ...harness.scope, taskId: task.id }));
    expect(read.workflowVersion).toBe(1);
    const workflow = cache.forTask(read);
    expect(workflow.definition.label).toBe("Design flow");
    expect(workflow.roles.map(({ id }) => id)).toContain(designerId());
  });

  test("an invalid file stops only new tasks: its tasks, board columns, and settings stay", async () => {
    await writeWorkflow("Design flow");
    const first = await run(
      workflows.newTaskWorkflow(harness.scope, workflowId(), await reviewed()),
    );
    await run(
      harness.store.createTask({
        ...harness.scope,
        task: { title: "Shared", issueType: "feature", priority: 2 },
        workflow: assignmentOf(first),
        status: "open",
      }),
    );
    const source = await reviewed();
    await writeFile(
      path.join(checkout, ".openducktor/workflows/design-flow.workflow.yaml"),
      "formatVersion: 1\n",
    );
    const context = await run(workflows.context(harness.scope));
    expect(context.newTaskWorkflows.map(({ id }) => id)).not.toContain(workflowId());
    expect(context.workflows).toContainEqual({ id: workflowId(), revision: 1 });
    const owners = await run(workflows.settingsOwners());
    expect(owners.latest.map(({ reference }) => reference.id)).toContain(workflowId());
    expect(owners.roles.map(({ id }) => id)).toContain(designerId());
    const error = await run(
      Effect.flip(workflows.newTaskWorkflow(harness.scope, workflowId(), source)),
    );
    expect(error.message).toContain("Fix the workflow file");
  });

  test("an untrusted checkout offers no file and refuses a repository workflow for a new task", async () => {
    await writeWorkflow("Design flow");
    const source = await reviewed();
    trusted = false;
    const context = await run(workflows.context(harness.scope));
    // Every client has Runners. Only desktop and web have Settings for a repository.
    expect(context.repositoryIssues).toEqual([
      "Open Runners and trust the shared files of this repository before you use its workflows.",
    ]);
    expect(context.newTaskWorkflows.map(({ id }) => id)).not.toContain(workflowId());
    const error = await run(
      Effect.flip(workflows.newTaskWorkflow(harness.scope, workflowId(), source)),
    );
    expect(error.message).toContain("not trusted");
  });

  test("an untrusted checkout without workflow files has no issue", async () => {
    trusted = false;
    await writeFile(path.join(checkout, ".openducktor.json"), '{ "version": 1 }');
    const context = await run(workflows.context(harness.scope));
    expect(context.repositoryIssues).toBeUndefined();
    await rm(path.join(checkout, ".openducktor"), { recursive: true });
    expect((await run(workflows.context(harness.scope))).repositoryIssues).toBeUndefined();
  });

  test("an untrusted checkout that the runner cannot open names its problem", async () => {
    trusted = false;
    await rm(checkout, { recursive: true });
    const context = await run(workflows.context(harness.scope));
    expect(context.repositoryIssues).toHaveLength(1);
    expect(context.repositoryIssues![0]).not.toContain("trust");
  });

  test("a workflow without a file is not available for a new task", async () => {
    await writeWorkflow("Design flow");
    const missing = await run(
      Effect.flip(
        workflows.newTaskWorkflow(
          harness.scope,
          repositoryWorkflowId(harness.workspaceId, "gone"),
          await reviewed(),
        ),
      ),
    );
    expect(missing.message).toContain("no longer in the repository");
  });
});
