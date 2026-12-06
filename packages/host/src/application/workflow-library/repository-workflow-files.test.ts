import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  repositoryRoleId,
  repositoryWorkflowId,
  type AgentRoleDefinition,
  type CompiledWorkflowDefinition,
  type WorkflowVersionDocument,
} from "@openducktor/contracts";
import {
  builtinWorkflowDocument,
  definitionOfDocument,
  nextVersionPrompts,
  roleFromInput,
} from "@openducktor/workflows";
import { Effect } from "effect";
import { createRepositoryFilesAdapter } from "../../adapters/filesystem/repository-files-adapter";

import { readRepositoryWorkflowFiles } from "./repository-workflow-files";
import { exportWorkflowFile } from "./workflow-file-codec";

const repositoryFiles = createRepositoryFilesAdapter();

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const role = (id: string): AgentRoleDefinition =>
  roleFromInput({
    id,
    label: "Designer",
    tools: [],
    workspaceAccess: "read",
    runtimeScopes: ["workspace"],
    instructions: "Design the screens.",
  });

const workflowText = (
  workflowId: string,
  roles: readonly AgentRoleDefinition[] = [],
  edit: (document: ReturnType<typeof builtinWorkflowDocument>) => void = () => {},
) => {
  const document = builtinWorkflowDocument();
  document.definition.id = workflowId;
  document.definition.label = `Flow ${workflowId}`;
  edit(document);
  for (const { id } of roles) document.definition.roles.push({ id, writes: [] });
  const version: WorkflowVersionDocument = {
    definition: definitionOfDocument(document, 1),
    prompts: nextVersionPrompts(document.prompts, []),
    layout: { states: {} },
  };
  return exportWorkflowFile(version, [...roles]).text;
};

const readFiles = async (
  files: Record<string, string>,
  hostWorkflows: readonly CompiledWorkflowDefinition[] = [],
) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "odt-repository-workflows-")));
  directories.push(root);
  await mkdir(path.join(root, ".openducktor/workflows"), { recursive: true });
  for (const [name, text] of Object.entries(files))
    await writeFile(path.join(root, ".openducktor/workflows", name), text);
  return Effect.runPromise(
    readRepositoryWorkflowFiles({
      checkout: await Effect.runPromise(repositoryFiles.openCheckout(root)),
      revisionOf: repositoryFiles.revisionOf,
      workspaceId: "ws",
      hostWorkflows,
    }),
  );
};

const sortingState = (label: string) => (document: ReturnType<typeof builtinWorkflowDocument>) => {
  document.definition.states.push({ id: "sorting", label });
};

describe("readRepositoryWorkflowFiles", () => {
  test("gives a valid file and its bundled roles host IDs that no host workflow can take", async () => {
    const { bundles, reviews } = await readFiles({
      "design-flow.workflow.yaml": workflowText("design-flow", [role("designer")]),
    });
    expect(bundles).toHaveLength(1);
    const [bundle] = bundles;
    const roleId = repositoryRoleId("ws", "design-flow", "designer");
    expect(bundle!.workflowId).toBe(repositoryWorkflowId("ws", "design-flow"));
    expect(bundle!.document.definition.id).toBe(bundle!.workflowId);
    expect(bundle!.roles.map(({ id }) => id)).toEqual([roleId]);
    expect(bundle!.document.definition.roles.map(({ id }) => id)).toContain(roleId);
    expect(bundle!.document.definition.roles.map(({ id }) => id)).not.toContain("designer");
    expect(reviews).toEqual([
      expect.objectContaining({
        state: "valid",
        authoredWorkflowId: "design-flow",
        roles: [{ id: "designer", label: "Designer", workspaceAccess: "read", tools: [] }],
      }),
    ]);
  });

  test("equal content gives an equal digest, and a change gives another", async () => {
    const first = await readFiles({ "a.workflow.yaml": workflowText("a") });
    const again = await readFiles({ "a.workflow.yaml": workflowText("a") });
    const changed = await readFiles({
      "a.workflow.yaml": workflowText("a").replace("label: Flow a", "label: Flow A2"),
    });
    expect(again.bundles[0]!.digest).toBe(first.bundles[0]!.digest);
    expect(changed.bundles[0]!.digest).not.toBe(first.bundles[0]!.digest);
  });

  test.each([
    [
      "the built-in workflow ID",
      { "builtin.workflow.yaml": workflowText("openducktor-spec-plan-build") },
      "uses the built-in workflow ID",
    ],
    [
      "a bundled role with a built-in role ID",
      { "a.workflow.yaml": workflowText("a", [role("build")]) },
      'built-in role ID "build"',
    ],
    ["text that is not a workflow file", { "a.workflow.yaml": "name: nope\n" }, "formatVersion"],
  ])("rejects %s and names the file", async (_name, files, message) => {
    const { bundles, reviews } = await readFiles(files);
    expect(bundles).toEqual([]);
    expect(reviews).toHaveLength(1);
    const [review] = reviews;
    expect(review!.state).toBe("invalid");
    if (review!.state === "valid") return;
    expect(review!.problem.message).toContain(message);
    expect(review!.problem.path).toStartWith(".openducktor/workflows/");
  });

  test("several files that claim one workflow ID are all invalid, and other files stay usable", async () => {
    const { bundles, reviews } = await readFiles({
      "one.workflow.yaml": workflowText("same"),
      "two.workflow.yaml": workflowText("same"),
      "other.workflow.yaml": workflowText("other"),
    });
    expect(bundles.map(({ authoredWorkflowId }) => authoredWorkflowId)).toEqual(["other"]);
    expect(
      reviews.filter(({ state }) => state === "invalid").map(({ path: file }) => file),
    ).toEqual([
      ".openducktor/workflows/one.workflow.yaml",
      ".openducktor/workflows/two.workflow.yaml",
    ]);
  });

  test("a file is not checked against the host workflow that it was saved from", async () => {
    const hostWorkflow = (id: string, label: string) => {
      const document = builtinWorkflowDocument();
      document.definition.id = id;
      sortingState(label)(document);
      return definitionOfDocument(document, 2);
    };
    const file = {
      "design-flow.workflow.yaml": workflowText("design-flow", [], sortingState("Sorting")),
    };
    const older = await readFiles(file, [hostWorkflow("design-flow", "Sorted")]);
    expect(older.reviews.map(({ state }) => state)).toEqual(["valid"]);
    const conflicting = await readFiles(file, [hostWorkflow("other-flow", "Sorted")]);
    expect(conflicting.reviews.map(({ state }) => state)).toEqual(["invalid"]);
  });

  test("a file that fails its own checks does not reject a valid peer", async () => {
    const valid = workflowText("valid", [], sortingState("Sorting"));
    const alone = await readFiles({ "valid.workflow.yaml": valid });
    expect(alone.bundles.map(({ authoredWorkflowId }) => authoredWorkflowId)).toEqual(["valid"]);
    const { bundles, reviews } = await readFiles({
      "valid.workflow.yaml": valid,
      "broken.workflow.yaml": workflowText("broken", [role("build")], sortingState("Sorted")),
    });
    expect(bundles.map(({ authoredWorkflowId }) => authoredWorkflowId)).toEqual(["valid"]);
    expect(reviews.find(({ path: file }) => file.endsWith("broken.workflow.yaml"))?.state).toBe(
      "invalid",
    );
  });
});
