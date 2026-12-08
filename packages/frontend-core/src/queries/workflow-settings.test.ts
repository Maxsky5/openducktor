import { describe, expect, test } from "bun:test";
import { compileWorkflowCatalog, taskWorkflowDescriptor } from "@openducktor/workflows";
import { createSharedBoardWorkflows } from "@openducktor/workflows/test-support";
import { workflowPromptSettings } from "./workflow-prompt-settings";
import { workflowSettingsData } from "./workflow-settings";

/** A host catalog with two custom workflows, where alpha has a second version. */
const catalogWithVersions = () => {
  const { alpha, beta, catalog } = createSharedBoardWorkflows();
  const alpha2 = taskWorkflowDescriptor(alpha);
  alpha2.definition.revision = 2;
  alpha2.definition.label = "alpha publishing v2";
  return {
    alpha,
    beta,
    compiled: compileWorkflowCatalog({ ...catalog, workflows: [...catalog.workflows, alpha2] }),
  };
};

describe("Settings data of custom workflows", () => {
  test("lists the latest version of each workflow and every catalog role", () => {
    const { compiled, beta } = catalogWithVersions();
    const data = workflowSettingsData(compiled);
    expect(data.latestWorkflows.map(({ reference }) => reference)).toEqual([
      { id: "alpha", revision: 2 },
      beta.reference,
    ]);
    expect(data.roles.map(({ role }) => role)).toEqual([
      "alpha_writer",
      "alpha_editor",
      "beta_writer",
      "beta_editor",
    ]);
    expect(data.workflowNotifications.map(({ kind }) => kind)).toEqual([
      "workflow.alpha.review",
      "workflow.beta.review",
    ]);
  });

  test("lists the bundled roles of a repository workflow only in its workspace", () => {
    const { beta, catalog } = createSharedBoardWorkflows();
    const origin = { kind: "repository" as const, workspaceId: "ws", authoredWorkflowId: "beta" };
    const bundledRoles = catalog.roles.filter(({ id }) => id.startsWith("beta_"));
    const compiled = compileWorkflowCatalog({
      ...catalog,
      workflows: catalog.workflows.map((descriptor) =>
        descriptor.definition.id === beta.reference.id
          ? { ...descriptor, bundledRoles, origin }
          : descriptor,
      ),
    });
    const data = workflowSettingsData(compiled, { workspaceId: "ws" });
    expect(data.roles.map(({ role, label, origin }) => [role, label, origin])).toEqual([
      ["alpha_writer", "alpha Writer", undefined],
      ["alpha_editor", "alpha Editor", undefined],
      ["beta_writer", "beta Writer (beta publishing)", origin],
      ["beta_editor", "beta Editor (beta publishing)", origin],
    ]);
    const hostRoles = ["alpha_writer", "alpha_editor"];
    for (const scope of [{ workspaceId: "other" }, {}])
      expect(workflowSettingsData(compiled, scope).roles.map(({ role }) => role)).toEqual(
        hostRoles,
      );
    // The prompts of host roles leave out the roles that a repository workflow bundles.
    expect(workflowPromptSettings(compiled).roles.map(({ id }) => id)).toEqual(hostRoles);
    // The repository prompts of the workspace show the instructions of its bundled roles.
    const repositoryPrompts = workflowPromptSettings(compiled, { workspaceId: "ws" });
    expect(
      repositoryPrompts.roleTemplates.map(({ roleIds, ownerTitle }) => [roleIds, ownerTitle]),
    ).toEqual([
      [["alpha_writer"], "alpha Writer"],
      [["alpha_editor"], "alpha Editor"],
      [["beta_writer"], "beta Writer (beta publishing)"],
      [["beta_editor"], "beta Editor (beta publishing)"],
    ]);
  });

  test("lists a repository workflow only in the views of its workspace, with a mark", () => {
    const { alpha, beta, catalog } = createSharedBoardWorkflows();
    const copy = taskWorkflowDescriptor(alpha);
    copy.definition.id = "repository:ws:alpha";
    const foreign = taskWorkflowDescriptor(beta);
    foreign.definition.id = "repository:other:beta";
    const compiled = compileWorkflowCatalog({
      ...catalog,
      workflows: [
        ...catalog.workflows,
        { ...copy, origin: { kind: "repository", workspaceId: "ws", authoredWorkflowId: "alpha" } },
        {
          ...foreign,
          origin: { kind: "repository", workspaceId: "other", authoredWorkflowId: "beta" },
        },
      ],
    });
    const ids = (scope: { workspaceId?: string }) =>
      workflowSettingsData(compiled, scope).latestWorkflows.map(({ reference }) => reference.id);
    expect(ids({})).toEqual(["alpha", "beta"]);
    expect(ids({ workspaceId: "ws" })).toEqual(["alpha", "beta", "repository:ws:alpha"]);
    expect(workflowPromptSettings(compiled).workflows.map(({ id }) => id)).toEqual([
      "alpha",
      "beta",
    ]);
    const repository = workflowPromptSettings(compiled, { workspaceId: "ws" });
    expect(repository.workflows.map(({ title }) => title)).toEqual([
      "alpha publishing",
      "beta publishing",
      "alpha publishing (repository)",
    ]);
    // Repository settings list a repository workflow by its file, so its section names its origin.
    expect(repository.workflows.map(({ origin }) => origin?.authoredWorkflowId)).toEqual([
      undefined,
      undefined,
      "alpha",
    ]);
    expect(repository.templates.map(({ key }) => key)).not.toContainEqual(
      expect.stringContaining("repository:other"),
    );
  });

  test("shows the prompts of the latest version under the workflow ID", () => {
    const { compiled } = catalogWithVersions();
    const prompts = workflowPromptSettings(compiled);
    expect(prompts.workflows.map(({ id, title }) => [id, title])).toEqual([
      ["alpha", "alpha publishing v2"],
      ["beta", "beta publishing"],
    ]);
    expect(prompts.roleTemplates.map(({ ownerTitle }) => ownerTitle)).toContain("beta Editor");
  });
});
