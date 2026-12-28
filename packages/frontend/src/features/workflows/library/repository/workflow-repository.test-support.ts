import { testWorkspaceRecordCheckouts } from "@openducktor/frontend-core/test-support/runner-fixture";
import type { RepoSharedSettingsReview, WorkflowLibraryEntry } from "@openducktor/contracts";
import { createWorkspaceRecordFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import type { WorkspaceRepository } from "./workflow-repository-model";

export type WorkflowFile = RepoSharedSettingsReview["workflows"][number];

const entry = (id: string, latestVersion: number | null = 2): WorkflowLibraryEntry => ({
  id,
  name: id,
  states: [],
  transitionCount: 0,
  source: "custom",
  latestVersion,
  draft: null,
  availability: { mode: "all" },
});

const builtin: WorkflowLibraryEntry = { ...entry("spec-plan-build", null), source: "builtin" };

export const validFile = (id: string, revision = `${id}-revision`): WorkflowFile => ({
  state: "valid",
  path: `.openducktor/workflows/${id}.workflow.yaml`,
  authoredWorkflowId: id,
  workflowId: `repository:${id}`,
  label: id,
  text: `workflow: ${id}\n`,
  revision,
  roles: [],
});

/** The published versions of "review", newest first. */
export const published = [
  { version: 3, revision: "v3" },
  { version: 2, revision: "v2" },
  { version: 1, revision: "v1" },
];
export const reviewVersions = new Map([["review", published]]);

export const invalidFile = (id: string): WorkflowFile => ({
  state: "invalid",
  path: `.openducktor/workflows/${id}.workflow.yaml`,
  text: "not: [yaml",
  revision: `${id}-revision`,
  problem: { path: id, message: "The file is not YAML.", nextAction: "Correct the file." },
});

export const front = createWorkspaceRecordFixture({
  workspaceId: "front",
  workspaceName: "Front",
  checkouts: testWorkspaceRecordCheckouts("/front"),
});
export const back = createWorkspaceRecordFixture({
  workspaceId: "back",
  workspaceName: "Back",
  checkouts: testWorkspaceRecordCheckouts("/back"),
});

export const ready = (
  workspace: typeof front,
  workflows: WorkflowFile[],
  trust: RepoSharedSettingsReview["trust"] = "trusted",
): WorkspaceRepository => ({
  workspace,
  read: { status: "ready", review: { trust, workflows } },
});

export const entries = [builtin, entry("review"), entry("idea", null)];
