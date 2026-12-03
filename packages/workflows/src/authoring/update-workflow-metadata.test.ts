import { describe, expect, test } from "bun:test";
import type { WorkflowDocument } from "@openducktor/contracts";
import { BUILTIN_ROLES } from "../builtin";
import { BUILTIN_WORKFLOW_ID, newWorkflowDocument } from "../library/documents";
import { bindRole } from "./document-edits";
import {
  updateWorkflowMetadata,
  type WorkflowMetadataEdit,
  type WorkflowMetadataEditContext,
} from "./update-workflow-metadata";

const CONTEXT: WorkflowMetadataEditContext = {
  roles: BUILTIN_ROLES,
  otherWorkflows: [],
  takenWorkflowIds: new Set(["bugs"]),
  latestVersion: null,
};
const BUILD = BUILTIN_ROLES[2]!.id;

const flow = (): WorkflowDocument => bindRole(newWorkflowDocument("flow", "Flow"), BUILD).document;

describe("updateWorkflowMetadata", () => {
  test("the name, the issue types, the default type, and the pull request roles apply", () => {
    const outcome = updateWorkflowMetadata(
      flow(),
      {
        name: "Fixes",
        issueTypes: {
          disable: ["feature"],
          update: [{ id: "bug", label: "Defect", guidance: "Name the steps.", icon: null }],
        },
        defaultIssueType: "task",
        pullRequestRoles: [BUILD],
      },
      CONTEXT,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const bug = outcome.document.definition.issueTypes[0]!;
    expect(bug).toEqual({
      id: "bug",
      label: "Defect",
      description: bug.description,
      guidance: "Name the steps.",
    });
    expect(outcome.summary).toMatchObject({
      workflowId: "flow",
      name: "Fixes",
      defaultIssueType: "task",
      pullRequestRoles: [BUILD],
    });
    expect(outcome.summary.issueTypes.map(({ id }) => id)).toEqual(["bug", "task"]);
  });

  test("a draft without a version takes a free workflow ID", () => {
    const outcome = updateWorkflowMetadata(flow(), { newWorkflowId: "fixes" }, CONTEXT);
    expect(outcome.ok && outcome.document.definition.id).toBe("fixes");
    expect(outcome.ok && outcome.summary).toMatchObject({
      workflowId: "fixes",
      previousWorkflowId: "flow",
    });
  });

  const rejections: [string, WorkflowMetadataEdit, Partial<WorkflowMetadataEditContext>, string][] =
    [
      [
        "an ID change after publication",
        { newWorkflowId: "fixes" },
        { latestVersion: 1 },
        "newWorkflowId",
      ],
      ["an ID that another workflow uses", { newWorkflowId: "bugs" }, {}, "newWorkflowId"],
      ["the built-in workflow ID", { newWorkflowId: BUILTIN_WORKFLOW_ID }, {}, "newWorkflowId"],
      [
        "an unsupported issue type update",
        { issueTypes: { disable: ["task"], update: [{ id: "task", label: "Chore" }] } },
        {},
        "issueTypes.update[0].id",
      ],
      [
        "a type to enable and disable",
        { issueTypes: { enable: ["bug"], disable: ["bug"] } },
        {},
        "issueTypes.disable[0]",
      ],
      [
        "an unsupported default type",
        { issueTypes: { disable: ["task"] }, defaultIssueType: "task" },
        {},
        "defaultIssueType",
      ],
      ["an unbound pull request role", { pullRequestRoles: ["qa"] }, {}, "pullRequestRoles[0]"],
    ];

  test.each(rejections)("%s changes nothing and names the field", (_name, edit, context, field) => {
    const document = flow();
    const before = structuredClone(document);
    const outcome = updateWorkflowMetadata(document, edit, { ...CONTEXT, ...context });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.field).toBe(field);
    expect(document).toEqual(before);
  });
});
