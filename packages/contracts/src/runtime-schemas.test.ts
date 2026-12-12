// @ts-expect-error
import { describe, expect, test } from "bun:test";
import { z, type JSONType } from "zod";
import opencodeRuntimeDescriptorFixture from "../../../docs/contracts/opencode-runtime-descriptor.fixture.json";
import runtimeDescriptorInvalidCasesFixture from "../../../docs/contracts/runtime-descriptor-invalid-cases.fixture.json";
import {
  agentSessionApprovalRequestSchema,
  agentSessionRecordSchema,
  agentSessionStopTargetSchema,
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  formatRuntimeDescriptorSchemaIssue,
  gitBranchSchema,
  gitCommitAllRequestSchema,
  gitCommitAllResultSchema,
  gitCurrentBranchSchema,
  gitDiffScopeSchema,
  gitFetchRemoteRequestSchema,
  gitFetchRemoteResultSchema,
  gitPullBranchRequestSchema,
  gitPullBranchResultSchema,
  gitRebaseBranchRequestSchema,
  gitRebaseBranchResultSchema,
  gitChangeSelectionRequestSchema,
  gitChangeSelectionResultSchema,
  gitUpstreamAheadBehindSchema,
  gitWorktreeStatusSchema,
  gitWorktreeStatusSnapshotSchema,
  gitWorktreeSummarySchema,
  ODT_WORKFLOW_AGENT_TOOL_NAMES,
  OPENCODE_ODT_TOOL_ID_PREFIXES,
  OPENCODE_RUNTIME_DESCRIPTOR,
  promptOverrideKey,
  type RuntimeDescriptor,
  repoConfigSchema,
  runtimeDescriptorSchema,
  runtimeInstanceRefSchema,
  runtimeInstanceSummarySchema,
  runtimeTransportSchema,
  slashCommandCatalogSchema,
  taskAgentSessionsSchema,
  taskCardSchema,
  taskWorktreeSummarySchema,
  toOpencodeExposedOdtToolIds,
  toOpencodeOdtToolAliases,
} from "./index";

const KICKOFF_KEY = promptOverrideKey({
  ownerKind: "workflow",
  ownerId: "rpi",
  promptId: "messages.spec_start",
});
const GUARDS_KEY = promptOverrideKey({
  ownerKind: "workflow",
  ownerId: "rpi",
  promptId: "workflow.rules",
});

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

const baseRepoConfigInput = {
  workspaceId: "repo",
  workspaceName: "Repo",
  checkout: { runnerId: RUNNER_ID, repoPath: "/repo" },
  defaultTargetBranch: { remote: "origin", branch: "main" },
};

const withRuntimeCapabilities = (
  overrides: Partial<RuntimeDescriptor["capabilities"]>,
): RuntimeDescriptor["capabilities"] => ({
  ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities,
  ...overrides,
});

const expectRuntimeDescriptorIssue = (
  descriptor: RuntimeDescriptor,
  expectedMessage: string,
): void => {
  const result = runtimeDescriptorSchema.safeParse(descriptor);
  expect(result.success).toBe(false);
  if (result.success) {
    return;
  }

  expect(result.error.issues).toEqual(
    expect.arrayContaining([expect.objectContaining({ message: expectedMessage })]),
  );
};

type RuntimeDescriptorInvalidCase = {
  name: string;
  patch: Array<{
    path: string[];
    value: JSONType;
  }>;
};

type RuntimeDescriptorFixtureObject = Record<string, JSONType>;
const runtimeDescriptorFixtureObjectSchema = z.record(z.string(), z.json());
const isRuntimeDescriptorFixtureObject = (
  value: JSONType | undefined,
): value is RuntimeDescriptorFixtureObject =>
  runtimeDescriptorFixtureObjectSchema.safeParse(value).success;

const cloneJson = <T>(value: T): T => structuredClone(value);

const applyJsonPatch = (
  target: RuntimeDescriptorFixtureObject,
  patch: RuntimeDescriptorInvalidCase["patch"],
): void => {
  for (const operation of patch) {
    let current: RuntimeDescriptorFixtureObject = target;
    for (const segment of operation.path.slice(0, -1)) {
      const next = current[segment];
      if (!isRuntimeDescriptorFixtureObject(next)) {
        throw new Error(`Invalid fixture path segment: ${operation.path.join(".")}`);
      }
      current = next;
    }
    const finalSegment = operation.path.at(-1);
    if (finalSegment === undefined) {
      throw new Error("Invalid empty fixture patch path");
    }
    current[finalSegment] = operation.value;
  }
};

const invalidRuntimeDescriptorCases: RuntimeDescriptorInvalidCase[] =
  runtimeDescriptorInvalidCasesFixture;

describe("runtime schemas", () => {
  test("formats runtime descriptor schema issues with capability ownership", () => {
    expect(
      formatRuntimeDescriptorSchemaIssue({
        path: ["capabilities", "history", "stableItemIds"],
        message:
          "Runtime descriptors with item-level history fidelity must expose stable item IDs.",
      }),
    ).toBe(
      "[launch_scoped] runtime descriptor schema violation at capabilities.history.stableItemIds: Runtime descriptors with item-level history fidelity must expose stable item IDs.",
    );

    expect(
      formatRuntimeDescriptorSchemaIssue({
        path: ["capabilities", "supportsAttachLiveSessions"],
        message: 'Unrecognized key: "supportsAttachLiveSessions"',
      }),
    ).toBe(
      '[baseline] runtime descriptor schema violation at capabilities.supportsAttachLiveSessions: Unrecognized key: "supportsAttachLiveSessions"',
    );
  });

  test("OpenCode descriptor fixture stays aligned with the TypeScript built-in", () => {
    const parsed = runtimeDescriptorSchema.parse(opencodeRuntimeDescriptorFixture);

    expect(parsed).toEqual(OPENCODE_RUNTIME_DESCRIPTOR);
  });

  test("Codex descriptor parses as a built-in runtime descriptor", () => {
    const parsed = runtimeDescriptorSchema.parse(CODEX_RUNTIME_DESCRIPTOR);

    expect(parsed).toEqual(CODEX_RUNTIME_DESCRIPTOR);
  });

  test("Codex descriptor declares live session refresh support", () => {
    expect(CODEX_RUNTIME_DESCRIPTOR.capabilities.sessionLifecycle).toMatchObject({
      supportsListLiveSessions: true,
    });
  });

  test("Codex descriptor advertises subagent support without execution modes", () => {
    expect(CODEX_RUNTIME_DESCRIPTOR.capabilities.optionalSurfaces).toMatchObject({
      supportsSubagents: true,
      supportedSubagentExecutionModes: [],
    });
  });

  test("Codex descriptor enables file search with structured file and folder references", () => {
    expect(CODEX_RUNTIME_DESCRIPTOR.capabilities.promptInput.supportsFileSearch).toBe(true);
    expect(CODEX_RUNTIME_DESCRIPTOR.capabilities.promptInput.supportsSubagentReferences).toBe(
      false,
    );
    expect(CODEX_RUNTIME_DESCRIPTOR.capabilities.promptInput.supportedParts).toEqual(
      expect.arrayContaining(["text", "skill_mention", "file_reference", "folder_reference"]),
    );
    expect(CODEX_RUNTIME_DESCRIPTOR.capabilities.promptInput.supportedParts).not.toContain(
      "subagent_reference",
    );
    expect(CODEX_RUNTIME_DESCRIPTOR.capabilities.promptInput.supportsAttachments).toBe(true);
  });

  test("Codex descriptor advertises its system slash command input", () => {
    expect(CODEX_RUNTIME_DESCRIPTOR.capabilities.promptInput.supportsSlashCommands).toBe(true);
    expect(CODEX_RUNTIME_DESCRIPTOR.capabilities.promptInput.supportedParts).toContain(
      "slash_command",
    );
  });

  test("Claude descriptor parses with SDK-native prompt and subagent capabilities", () => {
    const parsed = runtimeDescriptorSchema.parse(CLAUDE_RUNTIME_DESCRIPTOR);

    expect(parsed).toEqual(CLAUDE_RUNTIME_DESCRIPTOR);
    expect(parsed.capabilities.promptInput).toMatchObject({
      supportsAttachments: true,
      supportsSlashCommands: true,
      supportsFileSearch: true,
      supportsSkillReferences: true,
      supportsSubagentReferences: false,
    });
    expect(parsed.capabilities.promptInput.supportedParts).toEqual(
      expect.arrayContaining([
        "text",
        "slash_command",
        "skill_mention",
        "file_reference",
        "folder_reference",
      ]),
    );
    expect(parsed.capabilities.promptInput.supportedParts).not.toContain("subagent_reference");
    expect(parsed.workflowToolAliasesByCanonical.odt_read_task).toContain(
      "mcp__openducktor__odt_read_task",
    );
    expect(parsed.capabilities.optionalSurfaces).toMatchObject({
      supportsProfiles: false,
      supportsVariants: true,
      supportsTodos: true,
      supportsSubagents: true,
      supportedSubagentExecutionModes: ["foreground", "background"],
    });
  });

  test("runtime ref identifies a concrete running runtime", () => {
    const parsed = runtimeInstanceRefSchema.parse({
      kind: "opencode",
      runtimeId: " runtime-1 ",
    });

    expect(parsed).toEqual({
      kind: "opencode",
      runtimeId: "runtime-1",
    });
    expect(() => runtimeInstanceRefSchema.parse({ kind: "opencode" })).toThrow();
  });

  test.each(invalidRuntimeDescriptorCases)(
    "shared invalid runtime descriptor fixture is rejected: $name",
    (fixtureCase) => {
      const descriptor: RuntimeDescriptorFixtureObject = cloneJson(
        opencodeRuntimeDescriptorFixture,
      );
      applyJsonPatch(descriptor, fixtureCase.patch);

      const result = runtimeDescriptorSchema.safeParse(descriptor);

      expect(result.success).toBe(false);
    },
  );

  const stepState = { required: false, canSkip: true, available: false, completed: false };
  const projection = {
    workflow: { id: "openducktor-spec-plan-build", revision: 2 },
    workflowSteps: [],
    availableActions: [],
    agentWorkflows: { spec: stepState, planner: stepState, build: stepState, qa: stepState },
  };

  test("task card parses workflow status from host payloads and requires its projection", () => {
    const payload = {
      id: "task-1",
      title: "Sample",
      description: "",
      status: "spec_ready",
      priority: 2,
      issueType: "task",
      labels: [],
      artifactSummary: { spec: { present: false } },
      runnerId: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const parsed = taskCardSchema.parse({ ...payload, ...projection });

    expect(parsed.status).toBe("spec_ready");
    expect(parsed.targetBranch).toBeUndefined();
    expect(parsed.targetBranchError).toBeUndefined();
    expect(parsed.artifactSummary).toEqual({ spec: { present: false } });
    expect(parsed.agentWorkflows).toEqual(projection.agentWorkflows);
    expect(taskCardSchema.safeParse(payload).success).toBe(false);
  });

  test("task card accepts only the fixed issue types", () => {
    const parsed = taskCardSchema.parse({
      ...projection,
      id: "task-2",
      title: "Bug",
      description: "",
      status: "open",
      priority: 2,
      issueType: "bug",
      labels: [],
      artifactSummary: {},
      runnerId: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect(parsed.issueType).toBe("bug");
    for (const issueType of ["decision", ""])
      expect(taskCardSchema.safeParse({ ...parsed, issueType }).success).toBe(false);
  });

  test("task card parses document summary flags and updated timestamps", () => {
    const parsed = taskCardSchema.parse({
      ...projection,
      id: "task-3",
      title: "Docs",
      status: "open",
      priority: 2,
      issueType: "task",
      labels: [],
      availableActions: [],
      artifactSummary: {
        spec: { present: true, updatedAt: "2026-02-20T12:00:00.000Z" },
        plan: { present: false, updatedAt: null },
        qaReport: { present: true, updatedAt: "2026-02-20T13:00:00.000Z", verdict: "approved" },
      },
      runnerId: RUNNER_ID,
      agentWorkflows: {
        spec: {
          required: true,
          canSkip: false,
          available: true,
          completed: true,
        },
        planner: {
          required: true,
          canSkip: false,
          available: true,
          completed: false,
        },
        build: {
          required: true,
          canSkip: false,
          available: true,
          completed: false,
        },
        qa: {
          required: true,
          canSkip: false,
          available: false,
          completed: false,
        },
      },
      updatedAt: "2026-02-20T13:00:00.000Z",
      createdAt: "2026-02-20T12:00:00.000Z",
    });

    expect(parsed.artifactSummary).toEqual({
      spec: { present: true, updatedAt: "2026-02-20T12:00:00.000Z" },
      plan: { present: false },
      qaReport: { present: true, updatedAt: "2026-02-20T13:00:00.000Z", verdict: "approved" },
    });
    expect(parsed.agentWorkflows.spec.completed).toBe(true);
  });

  test("task card parses persisted task target branches from host payloads", () => {
    const parsed = taskCardSchema.parse({
      id: "task-4",
      title: "Branch override",
      status: "in_progress",
      priority: 2,
      issueType: "task",
      labels: [],
      artifactSummary: {},
      runnerId: null,
      ...projection,
      targetBranch: {
        remote: "origin",
        branch: "release/2026.04",
      },
      updatedAt: "2026-02-20T13:00:00.000Z",
      createdAt: "2026-02-20T12:00:00.000Z",
    });

    expect(parsed.targetBranch).toEqual({
      remote: "origin",
      branch: "release/2026.04",
    });
  });

  test("task card parses invalid task target branch errors from host payloads", () => {
    const parsed = taskCardSchema.parse({
      id: "task-5",
      title: "Broken branch override",
      status: "in_progress",
      priority: 2,
      issueType: "task",
      labels: [],
      artifactSummary: {},
      runnerId: null,
      ...projection,
      targetBranchError:
        "Invalid openducktor.targetBranch metadata: missing field `branch`. Fix the saved task metadata or choose a valid target branch again.",
      updatedAt: "2026-02-20T13:00:00.000Z",
      createdAt: "2026-02-20T12:00:00.000Z",
    });

    expect(parsed.targetBranch).toBeUndefined();
    expect(parsed.targetBranchError).toContain("Invalid openducktor.targetBranch metadata");
  });

  test("repo config accepts null worktree base path", () => {
    const parsed = repoConfigSchema.parse({
      ...baseRepoConfigInput,
      checkout: { ...baseRepoConfigInput.checkout, worktreeBasePath: null },
      branchPrefix: "obp",
      hooks: { beforeWorktreeRemoval: [] },
    });

    expect(parsed.checkout?.worktreeBasePath).toBeUndefined();
    expect(parsed.promptOverrides).toEqual({});
    expect(parsed.agentDefaults).toEqual({
      spec: undefined,
      planner: undefined,
      build: undefined,
      qa: undefined,
    });
  });

  test("repo config parses agent defaults", () => {
    const parsed = repoConfigSchema.parse({
      ...baseRepoConfigInput,
      checkout: { ...baseRepoConfigInput.checkout, worktreeBasePath: "/tmp/wt" },
      branchPrefix: "obp",
      hooks: { beforeWorktreeRemoval: [] },
      agentDefaults: {
        spec: {
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
          variant: "high",
          profileId: "build",
        },
      },
    });

    expect(parsed.agentDefaults.spec?.providerId).toBe("openai");
    expect(parsed.agentDefaults.spec?.runtimeKind).toBe("opencode");
    expect(parsed.agentDefaults.spec?.modelId).toBe("gpt-5");
    expect(parsed.agentDefaults.spec?.variant).toBe("high");
    expect(parsed.agentDefaults.spec?.profileId).toBe("build");
  });

  test("repo config parses prompt overrides and keeps base version metadata", () => {
    const parsed = repoConfigSchema.parse({
      ...baseRepoConfigInput,
      checkout: { ...baseRepoConfigInput.checkout, worktreeBasePath: "/tmp/wt" },
      branchPrefix: "obp",
      hooks: { beforeWorktreeRemoval: [] },
      promptOverrides: {
        [KICKOFF_KEY]: {
          template: "Custom kickoff for {{task.id}}",
          baseVersion: 1,
          enabled: false,
        },
      },
    });

    expect(parsed.promptOverrides[KICKOFF_KEY]?.template).toBe("Custom kickoff for {{task.id}}");
    expect(parsed.promptOverrides[KICKOFF_KEY]?.baseVersion).toBe(1);
    expect(parsed.promptOverrides[KICKOFF_KEY]?.enabled).toBe(false);
  });

  test("repo config allows empty prompt override templates", () => {
    const parsed = repoConfigSchema.parse({
      ...baseRepoConfigInput,
      checkout: { ...baseRepoConfigInput.checkout, worktreeBasePath: "/tmp/wt" },
      branchPrefix: "obp",
      hooks: { beforeWorktreeRemoval: [] },
      promptOverrides: {
        [GUARDS_KEY]: {
          template: "",
          baseVersion: 1,
          enabled: true,
        },
      },
    });

    expect(parsed.promptOverrides[GUARDS_KEY]?.template).toBe("");
    expect(parsed.promptOverrides[GUARDS_KEY]?.enabled).toBe(true);
  });

  test("repo config normalizes null agent default fields and entries", () => {
    const parsed = repoConfigSchema.parse({
      ...baseRepoConfigInput,
      checkout: { ...baseRepoConfigInput.checkout, worktreeBasePath: "/tmp/wt" },
      branchPrefix: "obp",
      hooks: { beforeWorktreeRemoval: [] },
      agentDefaults: {
        spec: {
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
          variant: null,
          profileId: null,
        },
        planner: null,
      },
    });

    expect(parsed.agentDefaults.spec?.variant).toBeUndefined();
    expect(parsed.agentDefaults.spec?.profileId).toBeUndefined();
    expect(parsed.agentDefaults.planner).toBeUndefined();
  });

  test("git schemas parse branch and current branch payloads", () => {
    const branch = gitBranchSchema.parse({
      name: "main",
      isCurrent: true,
      isRemote: false,
    });
    const current = gitCurrentBranchSchema.parse({
      name: null,
      detached: true,
    });

    expect(branch.name).toBe("main");
    expect(branch.isCurrent).toBe(true);
    expect(current.name).toBeUndefined();
    expect(current.detached).toBe(true);
  });

  test("branch responses preserve checked-out worktree paths", () => {
    const branch = {
      name: "feature/review",
      isCurrent: false,
      isRemote: false,
      worktreePath: "/other checkout",
    };
    expect(gitBranchSchema.parse(branch)).toEqual(branch);
  });

  test("git commit-all request and result payloads parse for success and no-op", () => {
    const commitRequest = gitCommitAllRequestSchema.parse({
      runnerId: RUNNER_ID,
      workspaceId: "repo",
      workingDir: null,
      message: "Build all changes",
    });
    const commitCommitted = gitCommitAllResultSchema.parse({
      outcome: "committed",
      commitHash: "abc123",
      output: "1 file changed",
    });
    const commitNoChanges = gitCommitAllResultSchema.parse({
      outcome: "no_changes",
      output: "nothing to commit",
    });

    expect(commitRequest.runnerId).toBe(RUNNER_ID);
    expect(commitRequest.workingDir).toBeUndefined();
    expect(commitRequest.message).toBe("Build all changes");
    expect(commitCommitted.outcome).toBe("committed");
    expect(commitNoChanges.outcome).toBe("no_changes");
  });

  test("git commit-all result rejects unknown outcome and malformed committed payloads", () => {
    expect(() =>
      gitCommitAllResultSchema.parse({
        outcome: "failed",
        output: "commit failed",
      }),
    ).toThrow();

    expect(() =>
      gitCommitAllResultSchema.parse({
        outcome: "committed",
        output: "did not include hash",
      }),
    ).toThrow();
  });

  test("git rebase branch request and result payloads parse for all outcomes", () => {
    const rebaseRequest = gitRebaseBranchRequestSchema.parse({
      runnerId: RUNNER_ID,
      workspaceId: "repo",
      targetBranch: "origin/main",
      workingDir: "/tmp/worktree",
    });
    const rebaseRebased = gitRebaseBranchResultSchema.parse({
      outcome: "rebased",
      output: "rebased",
    });
    const rebaseUpToDate = gitRebaseBranchResultSchema.parse({
      outcome: "up_to_date",
      output: "up to date",
    });
    const rebaseConflicts = gitRebaseBranchResultSchema.parse({
      outcome: "conflicts",
      conflictedFiles: ["src/index.ts", "src/main.ts"],
      output: "failed with conflicts",
    });

    expect(rebaseRequest.targetBranch).toBe("origin/main");
    expect(rebaseRequest.workingDir).toBe("/tmp/worktree");
    expect(rebaseRebased.outcome).toBe("rebased");
    expect(rebaseUpToDate.outcome).toBe("up_to_date");
    expect(rebaseConflicts.outcome).toBe("conflicts");
  });

  test("git rebase branch result rejects unknown and malformed payloads", () => {
    expect(() =>
      gitRebaseBranchResultSchema.parse({
        outcome: "invalid",
        output: "unknown",
      }),
    ).toThrow();

    expect(() =>
      gitRebaseBranchResultSchema.parse({
        outcome: "rebased",
      }),
    ).toThrow();
  });

  test("git rebase branch result rejects conflicts without file list", () => {
    expect(() =>
      gitRebaseBranchResultSchema.parse({
        outcome: "conflicts",
        output: "failed",
      }),
    ).toThrow();
  });

  test("git pull branch request and result payloads parse for all outcomes", () => {
    const pullRequest = gitPullBranchRequestSchema.parse({
      runnerId: RUNNER_ID,
      workspaceId: "repo",
      workingDir: null,
    });
    const pullResult = gitPullBranchResultSchema.parse({
      outcome: "pulled",
      output: "updated local branch",
    });
    const upToDateResult = gitPullBranchResultSchema.parse({
      outcome: "up_to_date",
      output: "Already up to date.",
    });
    const conflictsResult = gitPullBranchResultSchema.parse({
      outcome: "conflicts",
      conflictedFiles: ["src/main.ts"],
      output: "Automatic merge failed; fix conflicts and then commit the result.",
    });

    expect(pullRequest.runnerId).toBe(RUNNER_ID);
    expect(pullRequest.workingDir).toBeUndefined();
    expect(pullResult.outcome).toBe("pulled");
    expect(upToDateResult.outcome).toBe("up_to_date");
    expect(conflictsResult.outcome).toBe("conflicts");
  });

  test("git fetch remote request and result payloads parse", () => {
    const fetchRequest = gitFetchRemoteRequestSchema.parse({
      runnerId: RUNNER_ID,
      workspaceId: "repo",
      targetBranch: "origin/main",
      workingDir: null,
      force: true,
    });
    const fetchResult = gitFetchRemoteResultSchema.parse({
      outcome: "fetched",
      output: "From origin\n * [new branch]      main -> origin/main",
    });
    const skippedResult = gitFetchRemoteResultSchema.parse({
      outcome: "skipped_no_remote",
      output:
        "Skipped git fetch because no applicable remote is configured for this repo or branch.",
    });

    const recentResult = gitFetchRemoteResultSchema.parse({
      outcome: "skipped_recent",
      output: "Skipped git fetch because a fetch of the last 5 minutes updated each remote.",
    });

    expect(fetchRequest.runnerId).toBe(RUNNER_ID);
    expect(fetchRequest.workingDir).toBeUndefined();
    expect(fetchRequest.force).toBe(true);
    expect(fetchResult.outcome).toBe("fetched");
    expect(fetchResult.output).toContain("origin/main");
    expect(skippedResult.outcome).toBe("skipped_no_remote");
    expect(recentResult.outcome).toBe("skipped_recent");
  });

  test("git pull branch result rejects unknown and malformed payloads", () => {
    expect(() =>
      gitPullBranchResultSchema.parse({
        outcome: "invalid",
        output: "unknown",
      }),
    ).toThrow();

    expect(() =>
      gitPullBranchResultSchema.parse({
        outcome: "pulled",
      }),
    ).toThrow();

    expect(() =>
      gitPullBranchResultSchema.parse({
        outcome: "conflicts",
        output: "needs files",
      }),
    ).toThrow();

    expect(() =>
      gitFetchRemoteRequestSchema.parse({
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        targetBranch: "   ",
        force: false,
      }),
    ).toThrow();

    expect(() =>
      gitFetchRemoteRequestSchema.parse({
        runnerId: RUNNER_ID,
        workspaceId: "repo",
        targetBranch: "origin/main",
      }),
    ).toThrow();

    expect(() =>
      gitFetchRemoteResultSchema.parse({
        outcome: "fetched",
        output: 12,
      }),
    ).toThrow();

    expect(() =>
      gitFetchRemoteResultSchema.parse({
        outcome: "unknown",
        output: "nope",
      }),
    ).toThrow();
  });

  test("git change selection schema parses file and hunk requests", () => {
    const snapshot = {
      hashVersion: 2,
      statusHash: "0123456789abcdef",
      diffHash: "fedcba9876543210",
    };
    const request = {
      runnerId: RUNNER_ID,
      workspaceId: "repo",
      workingDir: null,
      expectedBranch: { name: "feature", detached: false },
      snapshots: { unstaged: snapshot, staged: snapshot },
      action: "discard",
      group: "unstaged",
    };

    const fileChange = gitChangeSelectionRequestSchema.parse({
      ...request,
      selection: { kind: "file", filePath: "src/main.ts" },
    });
    const hunkChange = gitChangeSelectionRequestSchema.parse({
      ...request,
      selection: { kind: "hunk", filePath: "src/main.ts", hunkIndex: 2 },
    });

    expect(fileChange.workingDir).toBeUndefined();
    expect(fileChange.selection).toEqual({ kind: "file", filePath: "src/main.ts" });
    expect(hunkChange.selection).toEqual({ kind: "hunk", filePath: "src/main.ts", hunkIndex: 2 });
    expect(() =>
      gitChangeSelectionRequestSchema.parse({
        ...request,
        snapshots: { unstaged: { ...snapshot, hashVersion: 0 }, staged: snapshot },
        selection: { kind: "file", filePath: "src/main.ts" },
      }),
    ).toThrow();
    expect(() =>
      gitChangeSelectionRequestSchema.parse({
        ...request,
        snapshots: { unstaged: { ...snapshot, statusHash: "stale" }, staged: snapshot },
        selection: { kind: "file", filePath: "src/main.ts" },
      }),
    ).toThrow();
    expect(() =>
      gitChangeSelectionRequestSchema.parse({
        ...request,
        selection: { kind: "hunk", filePath: "src/main.ts", hunkIndex: -1 },
      }),
    ).toThrow();
  });

  test("git change selection results carry the local changes after the write", () => {
    const snapshot = {
      hashVersion: 2,
      statusHash: "0123456789abcdef",
      diffHash: "fedcba9876543210",
    };
    const localChanges = {
      currentBranch: { name: "feature", detached: false },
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

    const result = gitChangeSelectionResultSchema.parse({
      affectedPaths: ["src/main.ts"],
      localChanges,
    });

    expect(result.localChanges.staged.snapshot).toEqual(snapshot);
    expect(() =>
      gitChangeSelectionResultSchema.parse({ affectedPaths: ["src/main.ts"] }),
    ).toThrow();
    expect(() =>
      gitChangeSelectionResultSchema.parse({ affectedPaths: [], localChanges }),
    ).toThrow();
  });

  test("git schemas parse worktree payloads", () => {
    const worktree = gitWorktreeSummarySchema.parse({
      branch: "feature/task-1",
      worktreePath: "/tmp/worktrees/task-1",
    });

    expect(worktree.branch).toBe("feature/task-1");
  });

  test("git worktree status schema parses consolidated snapshot payload", () => {
    const scope = gitDiffScopeSchema.parse("target");
    const upstream = gitUpstreamAheadBehindSchema.parse({
      outcome: "tracking",
      ahead: 2,
      behind: 0,
    });
    const snapshot = gitWorktreeStatusSnapshotSchema.parse({
      effectiveWorkingDir: "/repo",
      targetBranch: "origin/main",
      diffScope: scope,
      observedAtMs: 1731000000000,
      hashVersion: 1,
      statusHash: "0123456789abcdef",
      diffHash: "fedcba9876543210",
    });
    const status = gitWorktreeStatusSchema.parse({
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
      targetAheadBehind: { ahead: 1, behind: 3 },
      upstreamAheadBehind: upstream,
      snapshot,
    });

    expect(status.snapshot.diffScope).toBe("target");
    expect(status.upstreamAheadBehind.outcome).toBe("tracking");
    expect(status.targetAheadBehind.behind).toBe(3);
  });

  test("git worktree status snapshot schema rejects malformed hash metadata", () => {
    expect(() =>
      gitWorktreeStatusSnapshotSchema.parse({
        effectiveWorkingDir: "/repo",
        targetBranch: "origin/main",
        diffScope: "target",
        observedAtMs: 1731000000000,
        hashVersion: 1,
        statusHash: "status-hash",
        diffHash: "fedcba9876543210",
      }),
    ).toThrow();

    expect(() =>
      gitWorktreeStatusSnapshotSchema.parse({
        effectiveWorkingDir: "/repo",
        targetBranch: "origin/main",
        diffScope: "target",
        observedAtMs: 1731000000000,
        hashVersion: 1,
        statusHash: "0123456789abcdef",
        diffHash: "xyz",
      }),
    ).toThrow();
  });

  test("git upstream schema parses untracked outcome", () => {
    const upstream = gitUpstreamAheadBehindSchema.parse({
      outcome: "untracked",
      ahead: 4,
    });

    expect(upstream.outcome).toBe("untracked");
    if (upstream.outcome === "untracked") {
      expect(upstream.ahead).toBe(4);
    }
  });

  test("agent runtime summary parses host payload", () => {
    const parsed = runtimeInstanceSummarySchema.parse({
      kind: "opencode",
      runtimeId: "runtime-1",
      runtimeRoute: {
        type: "local_http",
        endpoint: "http://127.0.0.1:4100",
      },
      startedAt: "2026-01-01T00:00:00.000Z",
      descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
    });

    expect(parsed.runtimeId).toBe("runtime-1");
    expect(parsed.runtimeRoute).toEqual({
      type: "local_http",
      endpoint: "http://127.0.0.1:4100",
    });
    expect(parsed.descriptor.capabilities.promptInput.supportsSlashCommands).toBe(true);
    expect(parsed.descriptor.capabilities.promptInput.supportsFileSearch).toBe(true);
    expect(parsed.descriptor.capabilities.optionalSurfaces.supportsSubagents).toBe(true);
    expect(parsed.descriptor.capabilities.optionalSurfaces.supportedSubagentExecutionModes).toEqual(
      ["foreground", "background"],
    );
    expect(parsed.descriptor.readOnlyRoleBlockedTools).toContain("apply_patch");
    expect(parsed.descriptor.readOnlyRoleBlockedTools).not.toContain("bash");
    expect(parsed.descriptor.workflowToolAliasesByCanonical.odt_set_task_artifact).toEqual([
      "openducktor_odt_set_task_artifact",
      "functions.openducktor_odt_set_task_artifact",
    ]);
  });

  test("OpenCode ODT tool alias helpers expose the runtime descriptor aliases", () => {
    expect(OPENCODE_ODT_TOOL_ID_PREFIXES).toEqual(["openducktor_", "functions.openducktor_"]);
    expect(toOpencodeOdtToolAliases("odt_read_task")).toEqual([
      "openducktor_odt_read_task",
      "functions.openducktor_odt_read_task",
    ]);
    expect(toOpencodeExposedOdtToolIds("odt_read_task")).toEqual([
      "odt_read_task",
      "openducktor_odt_read_task",
      "functions.openducktor_odt_read_task",
    ]);
  });

  test("OpenCode runtime descriptor aliases stay generated from canonical ODT tool names", () => {
    for (const canonicalTool of ODT_WORKFLOW_AGENT_TOOL_NAMES) {
      expect(OPENCODE_RUNTIME_DESCRIPTOR.workflowToolAliasesByCanonical[canonicalTool]).toEqual(
        toOpencodeOdtToolAliases(canonicalTool),
      );
    }
  });

  test("runtime instance summary rejects live/transient fields outside the summary contract", () => {
    const result = runtimeInstanceSummarySchema.safeParse({
      kind: "opencode",
      runtimeId: "runtime-1",
      runtimeRoute: {
        type: "local_http",
        endpoint: "http://127.0.0.1:4100",
      },
      startedAt: "2026-01-01T00:00:00.000Z",
      descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
      endpoint: "http://127.0.0.1:4100",
      baseUrl: "http://127.0.0.1:4100",
      pendingQuestions: [],
    });

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    expect(result.error.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "unrecognized_keys",
          keys: expect.arrayContaining(["endpoint", "baseUrl", "pendingQuestions"]),
        }),
      ]),
    );
  });

  test("runtime descriptor rejects workflow alias collisions across canonical tools", () => {
    expect(() =>
      runtimeDescriptorSchema.parse({
        ...OPENCODE_RUNTIME_DESCRIPTOR,
        workflowToolAliasesByCanonical: {
          ...OPENCODE_RUNTIME_DESCRIPTOR.workflowToolAliasesByCanonical,
          odt_set_task_artifact: ["openducktor_odt_set_task_artifact"],
          odt_read_task: ["openducktor_odt_set_task_artifact"],
        },
      }),
    ).toThrow('assigned to canonical tool \\"odt_read_task\\"');
  });

  test("runtime descriptor rejects canonical odt tool ids inside workflow alias metadata", () => {
    expect(() =>
      runtimeDescriptorSchema.parse({
        ...OPENCODE_RUNTIME_DESCRIPTOR,
        workflowToolAliasesByCanonical: {
          ...OPENCODE_RUNTIME_DESCRIPTOR.workflowToolAliasesByCanonical,
          odt_set_task_artifact: ["odt_set_task_artifact"],
        },
      }),
    ).toThrow("Runtime workflow aliases must not repeat canonical odt_* tool IDs.");
  });

  test("runtime descriptor reports only the canonical-id validation issue for repeated canonical aliases", () => {
    const result = runtimeDescriptorSchema.safeParse({
      ...OPENCODE_RUNTIME_DESCRIPTOR,
      workflowToolAliasesByCanonical: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.workflowToolAliasesByCanonical,
        odt_set_task_artifact: ["odt_set_task_artifact"],
        odt_read_task: ["odt_set_task_artifact"],
      },
    });

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    expect(result.error.issues).toHaveLength(2);
    expect(result.error.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: ["workflowToolAliasesByCanonical", "odt_set_task_artifact", 0],
          message: "Runtime workflow aliases must not repeat canonical odt_* tool IDs.",
        }),
        expect.objectContaining({
          path: ["workflowToolAliasesByCanonical", "odt_read_task", 0],
          message: "Runtime workflow aliases must not repeat canonical odt_* tool IDs.",
        }),
      ]),
    );
  });

  test("runtime descriptor rejects unknown workflow alias keys", () => {
    const result = runtimeDescriptorSchema.safeParse({
      ...OPENCODE_RUNTIME_DESCRIPTOR,
      workflowToolAliasesByCanonical: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.workflowToolAliasesByCanonical,
        odt_set_task_artifactc: ["openducktor_odt_set_task_artifact"],
      },
    });

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    expect(result.error.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "unrecognized_keys",
          path: ["workflowToolAliasesByCanonical"],
          keys: ["odt_set_task_artifactc"],
        }),
      ]),
    );
  });

  test("runtime descriptor rejects blank and duplicate read-only blocked tool ids", () => {
    const result = runtimeDescriptorSchema.safeParse({
      ...OPENCODE_RUNTIME_DESCRIPTOR,
      readOnlyRoleBlockedTools: [" apply_patch ", "apply_patch", "   "],
    });

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    expect(result.error.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: "Read-only blocked runtime tool IDs must be unique.",
          path: ["readOnlyRoleBlockedTools"],
        }),
        expect.objectContaining({
          code: "too_small",
          path: ["readOnlyRoleBlockedTools", 2],
        }),
      ]),
    );
  });

  test("runtime descriptor trims workflow aliases before validation", () => {
    const result = runtimeDescriptorSchema.safeParse({
      ...OPENCODE_RUNTIME_DESCRIPTOR,
      workflowToolAliasesByCanonical: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.workflowToolAliasesByCanonical,
        odt_apply_workflow_event: [" shared_alias "],
        odt_set_pull_request: ["shared_alias"],
        odt_read_task: [" odt_set_task_artifact "],
        odt_set_task_artifact: [" runtime_artifact ", "runtime_artifact", "   "],
      },
    });

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    expect(result.error.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message:
            'Runtime workflow alias "shared_alias" is already assigned to canonical tool "odt_apply_workflow_event".',
          path: ["workflowToolAliasesByCanonical", "odt_set_pull_request", 0],
        }),
        expect.objectContaining({
          message: "Runtime workflow aliases must not repeat canonical odt_* tool IDs.",
          path: ["workflowToolAliasesByCanonical", "odt_read_task", 0],
        }),
        expect.objectContaining({
          message: "Workflow tool aliases for a canonical tool must be unique.",
          path: ["workflowToolAliasesByCanonical", "odt_set_task_artifact"],
        }),
        expect.objectContaining({
          code: "too_small",
          path: ["workflowToolAliasesByCanonical", "odt_set_task_artifact", 2],
        }),
      ]),
    );
  });

  test("runtime descriptor and capabilities reject stale flat capability fields", () => {
    const result = runtimeDescriptorSchema.safeParse({
      ...OPENCODE_RUNTIME_DESCRIPTOR,
      capabilities: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities,
        supportsMcpStatus: true,
        workflow: {
          ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.workflow,
          supportedScopes: [
            ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.workflow.supportedScopes,
            "workspace",
          ],
        },
      },
      endpoint: "http://127.0.0.1:4444",
    });

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    expect(result.error.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "unrecognized_keys",
          keys: ["endpoint"],
          path: [],
        }),
        expect.objectContaining({
          code: "unrecognized_keys",
          keys: ["supportsMcpStatus"],
          path: ["capabilities"],
        }),
        expect.objectContaining({
          message: "Supported runtime scopes must be unique.",
          path: ["capabilities", "workflow", "supportedScopes"],
        }),
      ]),
    );
  });

  test("runtime route and connection schemas accept stdio transports", () => {
    expect(
      runtimeInstanceSummarySchema.parse({
        kind: "opencode",
        runtimeId: "runtime-stdio",
        runtimeRoute: {
          type: "stdio",
          identity: " runtime-stdio ",
        },
        startedAt: "2026-01-01T00:00:00.000Z",
        descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
      }).runtimeRoute,
    ).toEqual({ type: "stdio", identity: "runtime-stdio" });

    expect(
      runtimeTransportSchema.parse({
        type: "stdio",
        identity: " runtime-stdio ",
        workingDirectory: "/repo",
      }),
    ).toEqual({
      type: "stdio",
      identity: "runtime-stdio",
      workingDirectory: "/repo",
    });
  });

  test("runtime route schemas represent host-owned services without a fake transport", () => {
    expect(
      runtimeInstanceSummarySchema.parse({
        kind: "claude",
        runtimeId: "runtime-claude",
        runtimeRoute: {
          type: "host_service",
          identity: " runtime-claude ",
        },
        startedAt: "2026-01-01T00:00:00.000Z",
        descriptor: CLAUDE_RUNTIME_DESCRIPTOR,
      }).runtimeRoute,
    ).toEqual({ type: "host_service", identity: "runtime-claude" });
  });

  test("runtime route schema rejects malformed stdio payloads", () => {
    const baseSummary = {
      kind: "opencode",
      runtimeId: "runtime-stdio",
      startedAt: "2026-01-01T00:00:00.000Z",
      descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
    } as const;

    expect(() =>
      runtimeInstanceSummarySchema.parse({
        ...baseSummary,
        runtimeRoute: { type: "stdio" },
      }),
    ).toThrow();

    expect(() =>
      runtimeInstanceSummarySchema.parse({
        ...baseSummary,
        runtimeRoute: { type: "stdio", identity: "   " },
      }),
    ).toThrow();

    expect(() =>
      runtimeInstanceSummarySchema.parse({
        ...baseSummary,
        runtimeRoute: {
          type: "stdio",
          identity: "runtime-stdio",
          endpoint: "http://127.0.0.1:4444",
        },
      }),
    ).toThrow();
  });

  test("runtime capabilities reject execution modes when subagents are unsupported", () => {
    expect(() =>
      runtimeDescriptorSchema.parse({
        ...OPENCODE_RUNTIME_DESCRIPTOR,
        capabilities: withRuntimeCapabilities({
          optionalSurfaces: {
            ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.optionalSurfaces,
            supportsSubagents: false,
            supportedSubagentExecutionModes: ["foreground"],
          },
        }),
      }),
    ).toThrow(
      "Runtime descriptors that do not support subagents must not declare subagent execution modes.",
    );
  });

  test("runtime capabilities validate lifecycle, history, approval, and prompt invariants", () => {
    expectRuntimeDescriptorIssue(
      {
        ...OPENCODE_RUNTIME_DESCRIPTOR,
        capabilities: withRuntimeCapabilities({
          sessionLifecycle: {
            ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.sessionLifecycle,
            supportedStartModes: ["fresh", "reuse", "fork"],
            supportsSessionFork: false,
            forkTargets: [],
          },
        }),
      },
      'Runtime descriptors that allow "fork" start mode must support session forks.',
    );

    expectRuntimeDescriptorIssue(
      {
        ...OPENCODE_RUNTIME_DESCRIPTOR,
        capabilities: withRuntimeCapabilities({
          history: {
            ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.history,
            fidelity: "item",
            stableItemIds: false,
          },
        }),
      },
      "Runtime descriptors with item-level history fidelity must expose stable item IDs.",
    );

    expectRuntimeDescriptorIssue(
      {
        ...OPENCODE_RUNTIME_DESCRIPTOR,
        capabilities: withRuntimeCapabilities({
          approvals: {
            ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.approvals,
            supportedRequestTypes: ["permission_grant"],
            supportedReplyOutcomes: ["approve_once"],
          },
        }),
      },
      'Runtime descriptors with approval requests must support the "reject" reply outcome.',
    );

    expectRuntimeDescriptorIssue(
      {
        ...OPENCODE_RUNTIME_DESCRIPTOR,
        capabilities: withRuntimeCapabilities({
          promptInput: {
            ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.promptInput,
            supportsFileSearch: true,
            supportedParts: ["text", "slash_command"],
            supportsSubagentReferences: false,
          },
        }),
      },
      "Runtime descriptors that support file search must declare file or folder prompt references.",
    );

    expectRuntimeDescriptorIssue(
      {
        ...OPENCODE_RUNTIME_DESCRIPTOR,
        capabilities: withRuntimeCapabilities({
          history: {
            ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.history,
            limitations: ["message-level only", "message-level only"],
          },
        }),
      },
      "Runtime history limitations must be unique.",
    );
  });

  test("runtime lifecycle requires an explicit interrupted-turn resume capability", () => {
    const { supportsInterruptedTurnResume: _omitted, ...lifecycleWithoutResume } =
      OPENCODE_RUNTIME_DESCRIPTOR.capabilities.sessionLifecycle;
    const result = runtimeDescriptorSchema.safeParse({
      ...OPENCODE_RUNTIME_DESCRIPTOR,
      capabilities: withRuntimeCapabilities({
        sessionLifecycle: lifecycleWithoutResume,
      }),
    });

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    expect(result.error.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: ["capabilities", "sessionLifecycle", "supportsInterruptedTurnResume"],
        }),
      ]),
    );

    for (const descriptor of [
      OPENCODE_RUNTIME_DESCRIPTOR,
      CODEX_RUNTIME_DESCRIPTOR,
      CLAUDE_RUNTIME_DESCRIPTOR,
    ]) {
      const parsed = runtimeDescriptorSchema.parse(descriptor);
      expect(parsed.capabilities.sessionLifecycle.supportsInterruptedTurnResume).toEqual(
        expect.any(Boolean),
      );
    }
  });

  test("usage limit auto-resume requires interrupted turn resume", () => {
    const result = runtimeDescriptorSchema.safeParse({
      ...OPENCODE_RUNTIME_DESCRIPTOR,
      capabilities: withRuntimeCapabilities({
        sessionLifecycle: {
          ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.sessionLifecycle,
          supportsInterruptedTurnResume: false,
          supportsUsageLimitAutoResume: true,
        },
      }),
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: ["capabilities", "sessionLifecycle", "supportsUsageLimitAutoResume"],
        }),
      ]),
    );
    expect(
      CLAUDE_RUNTIME_DESCRIPTOR.capabilities.sessionLifecycle.supportsUsageLimitAutoResume,
    ).toBe(true);
    expect(
      CODEX_RUNTIME_DESCRIPTOR.capabilities.sessionLifecycle.supportsUsageLimitAutoResume,
    ).toBe(true);
  });

  test("runtime descriptor accepts item history and structured approval semantics", () => {
    const itemHistoryDescriptor = runtimeDescriptorSchema.parse({
      kind: "opencode",
      label: "OpenCode item history fixture",
      description: "Runtime fixture with item-level event history.",
      readOnlyRoleBlockedTools: ["shell", "apply_patch"],
      workflowToolAliasesByCanonical: OPENCODE_RUNTIME_DESCRIPTOR.workflowToolAliasesByCanonical,
      updateAction: "Update the runtime.",
      enableOnDiscovery: true,
      capabilities: withRuntimeCapabilities({
        provisioningMode: "external",
        workflow: {
          supportsOdtWorkflowTools: true,
          supportedScopes: ["workspace", "task", "build"],
        },
        sessionLifecycle: {
          supportedStartModes: ["fresh", "reuse", "fork"],
          supportsSessionFork: true,
          forkTargets: ["session", "message", "item"],
          supportsListLiveSessions: true,
          supportsPendingInputSnapshots: true,
          supportsInterruptedTurnResume: true,
          supportsUsageLimitAutoResume: false,
        },
        history: {
          loadable: true,
          fidelity: "item",
          replay: "event_replay",
          stableItemIds: true,
          stableItemOrder: true,
          exposesCompletionState: true,
          limitations: [],
        },
        approvals: {
          supportedRequestTypes: [
            "command_execution",
            "file_change",
            "permission_grant",
            "runtime_tool",
          ],
          supportedReplyOutcomes: ["approve_once", "approve_turn", "approve_session", "reject"],
          omittedPermissionBehavior: "requires_explicit_response",
          pendingVisibility: ["live_snapshot", "history"],
          canClassifyMutatingRequests: true,
          readOnlyAutoRejectSafe: true,
        },
        structuredInput: {
          supportsQuestions: true,
          supportsMultipleQuestions: true,
          supportedAnswerModes: ["free_text", "single_select", "multi_select"],
          supportsRequiredQuestions: true,
          supportsDefaultValues: true,
          supportsSecretInput: true,
          supportsCustomAnswers: true,
          supportsQuestionResolution: true,
          pendingVisibility: ["live_snapshot", "history"],
        },
        promptInput: {
          supportedParts: [
            "text",
            "slash_command",
            "file_reference",
            "folder_reference",
            "skill_mention",
            "subagent_reference",
            "app_mention",
            "plugin_mention",
            "runtime_specific",
          ],
          supportsAttachments: true,
          supportsSlashCommands: true,
          supportsFileSearch: true,
          supportsSkillReferences: true,
          supportsSubagentReferences: true,
        },
      }),
    });

    expect(itemHistoryDescriptor.capabilities.history.fidelity).toBe("item");
    expect(itemHistoryDescriptor.capabilities.approvals.pendingVisibility).toContain("history");
    expect(itemHistoryDescriptor.capabilities.promptInput.supportedParts).toContain(
      "skill_mention",
    );
    expect(itemHistoryDescriptor.capabilities.promptInput.supportedParts).toContain(
      "runtime_specific",
    );
  });

  test("runtime descriptor validates skill reference capability invariants", () => {
    expectRuntimeDescriptorIssue(
      {
        ...CODEX_RUNTIME_DESCRIPTOR,
        capabilities: withRuntimeCapabilities({
          promptInput: {
            ...CODEX_RUNTIME_DESCRIPTOR.capabilities.promptInput,
            supportedParts: ["text"],
            supportsSkillReferences: true,
          },
        }),
      },
      "Runtime descriptors that support skill references must declare skill mention prompt parts.",
    );

    expectRuntimeDescriptorIssue(
      {
        ...OPENCODE_RUNTIME_DESCRIPTOR,
        capabilities: withRuntimeCapabilities({
          promptInput: {
            ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.promptInput,
            supportedParts: ["text", "skill_mention"],
            supportsSlashCommands: false,
            supportsFileSearch: false,
            supportsSkillReferences: false,
          },
        }),
      },
      "Runtime descriptors that do not support skill references must not declare skill mention prompt parts.",
    );
  });

  test("runtime descriptor validates subagent reference capability invariants", () => {
    expectRuntimeDescriptorIssue(
      {
        ...OPENCODE_RUNTIME_DESCRIPTOR,
        capabilities: withRuntimeCapabilities({
          promptInput: {
            ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.promptInput,
            supportedParts: ["text", "file_reference", "folder_reference"],
            supportsSlashCommands: false,
            supportsSubagentReferences: true,
          },
        }),
      },
      "Runtime descriptors that support subagent references must declare subagent reference prompt parts.",
    );

    expectRuntimeDescriptorIssue(
      {
        ...CODEX_RUNTIME_DESCRIPTOR,
        capabilities: withRuntimeCapabilities({
          promptInput: {
            ...CODEX_RUNTIME_DESCRIPTOR.capabilities.promptInput,
            supportedParts: [
              "text",
              "skill_mention",
              "file_reference",
              "folder_reference",
              "subagent_reference",
            ],
            supportsSubagentReferences: false,
          },
        }),
      },
      "Runtime descriptors that do not support subagent references must not declare subagent reference prompt parts.",
    );
  });

  test("runtime descriptor rejects live pending snapshots when snapshot support is disabled", () => {
    const result = runtimeDescriptorSchema.safeParse({
      ...OPENCODE_RUNTIME_DESCRIPTOR,
      capabilities: withRuntimeCapabilities({
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities,
        sessionLifecycle: {
          ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.sessionLifecycle,
          supportsPendingInputSnapshots: false,
        },
        approvals: {
          ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.approvals,
          pendingVisibility: ["live_snapshot"],
        },
        structuredInput: {
          ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.structuredInput,
          pendingVisibility: ["live_snapshot"],
        },
      }),
    });

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    expect(result.error.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: "Approval live snapshot visibility requires pending input snapshot support.",
          path: ["capabilities", "approvals", "pendingVisibility"],
        }),
        expect.objectContaining({
          message:
            "Structured input live snapshot visibility requires pending input snapshot support.",
          path: ["capabilities", "structuredInput", "pendingVisibility"],
        }),
      ]),
    );
  });

  test("runtime connection schema rejects malformed stdio payloads", () => {
    expect(() =>
      runtimeTransportSchema.parse({
        type: "stdio",
        workingDirectory: "/repo",
      }),
    ).toThrow();

    expect(() =>
      runtimeTransportSchema.parse({
        type: "stdio",
        identity: "runtime-stdio",
      }),
    ).toThrow();

    expect(() =>
      runtimeTransportSchema.parse({
        type: "stdio",
        identity: "   ",
        workingDirectory: "/repo",
      }),
    ).toThrow();

    expect(() =>
      runtimeTransportSchema.parse({
        type: "stdio",
        identity: "runtime-stdio",
        endpoint: "http://127.0.0.1:4444",
        workingDirectory: "/repo",
      }),
    ).toThrow();
  });

  test("task worktree summary enforces a non-empty working directory", () => {
    expect(
      taskWorktreeSummarySchema.parse({
        workingDirectory: "/repo/worktrees/task-1",
      }),
    ).toEqual({
      workingDirectory: "/repo/worktrees/task-1",
    });
    expect(() =>
      taskWorktreeSummarySchema.parse({
        workingDirectory: "   ",
      }),
    ).toThrow();
  });

  test("slash command catalog parses runtime command metadata", () => {
    const parsed = slashCommandCatalogSchema.parse({
      commands: [
        {
          id: "review",
          trigger: "review",
          title: "review",
          description: "Review changes",
          source: "command",
          hints: ["$ARGUMENTS"],
        },
      ],
    });

    expect(parsed.commands).toEqual([
      {
        id: "review",
        trigger: "review",
        title: "review",
        description: "Review changes",
        source: "command",
        hints: ["$ARGUMENTS"],
      },
    ]);
  });

  test("slash command catalog accepts runtime command names with whitespace", () => {
    expect(
      slashCommandCatalogSchema.parse({
        commands: [
          {
            id: "gitnexus:detect_impact (MCP)",
            trigger: "gitnexus:detect_impact (MCP)",
            title: "gitnexus:detect_impact (MCP)",
            source: "command",
            hints: ["scope", "base_ref"],
          },
        ],
      }).commands[0]?.trigger,
    ).toBe("gitnexus:detect_impact (MCP)");
  });

  test("slash command catalog rejects malformed triggers", () => {
    const result = slashCommandCatalogSchema.safeParse({
      commands: [
        {
          id: "review",
          trigger: "review/now",
          title: "review",
          hints: [],
        },
      ],
    });

    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error("Expected malformed slash command trigger to be rejected");
    }
    expect(result.error.issues[0]?.message).toBe(
      'Invalid slash command trigger "review/now": must contain no slashes',
    );
  });

  test("slash command catalog rejects duplicate ids and triggers", () => {
    expect(() =>
      slashCommandCatalogSchema.parse({
        commands: [
          {
            id: "review",
            trigger: "review",
            title: "review",
            hints: [],
          },
          {
            id: "review",
            trigger: "review",
            title: "review again",
            hints: [],
          },
        ],
      }),
    ).toThrow("Duplicate slash command id: review");
  });

  test("agent session record parses persisted history payload", () => {
    const parsed = agentSessionRecordSchema.parse({
      externalSessionId: "session-opencode-1",
      role: "spec",
      startedAt: "2026-02-18T17:11:00.000Z",
      runtimeKind: "opencode",
      runnerId: RUNNER_ID,
      workingDirectory: "/repo",
      selectedModel: {
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "high",
        profileId: "architect",
      },
    });

    expect(parsed.role).toBe("spec");
    expect(parsed.externalSessionId).toBe("session-opencode-1");
    expect(parsed.runtimeKind).toBe("opencode");
    expect(parsed.selectedModel?.modelId).toBe("gpt-5");
  });

  test("task agent sessions parses a batch session response", () => {
    const parsed = taskAgentSessionsSchema.parse({
      taskId: "task-1",
      agentSessions: [
        {
          externalSessionId: "session-opencode-1",
          role: "spec",
          startedAt: "2026-02-18T17:11:00.000Z",
          runtimeKind: "opencode",
          runnerId: RUNNER_ID,
          workingDirectory: "/repo",
          selectedModel: null,
        },
      ],
    });

    expect(parsed.taskId).toBe("task-1");
    expect(parsed.agentSessions).toHaveLength(1);
  });

  test("task agent sessions rejects invalid nested session records", () => {
    expect(() =>
      taskAgentSessionsSchema.parse({
        taskId: "task-1",
        agentSessions: [
          {
            externalSessionId: "session-opencode-1",
            role: " ",
            startedAt: "2026-02-18T17:11:00.000Z",
            runtimeKind: "opencode",
            runnerId: RUNNER_ID,
            workingDirectory: "/repo",
            selectedModel: null,
          },
        ],
      }),
    ).toThrow();
  });

  test("task agent sessions rejects blank task IDs", () => {
    expect(() =>
      taskAgentSessionsSchema.parse({
        taskId: " ",
        agentSessions: [],
      }),
    ).toThrow();
  });

  test("agent session record parses compact persisted payload with explicit runtime kind", () => {
    const parsed = agentSessionRecordSchema.parse({
      externalSessionId: "obp-session-2",
      role: "planner",
      startedAt: "2026-02-18T17:11:00.000Z",
      runtimeKind: "opencode",
      runnerId: RUNNER_ID,
      workingDirectory: "/repo",
    });

    expect(parsed.role).toBe("planner");
    expect(parsed.externalSessionId).toBe("obp-session-2");
    expect(parsed.runtimeKind).toBe("opencode");
    expect(parsed.selectedModel).toBeNull();
  });

  test("agent session record strips legacy non-durable fields", () => {
    const parsed = agentSessionRecordSchema.parse({
      sessionId: "obp-session-2",
      externalSessionId: "obp-session-2",
      role: "planner",
      startedAt: "2026-02-18T17:11:00.000Z",
      runtimeKind: "opencode",
      runnerId: RUNNER_ID,
      workingDirectory: "/repo",
      systemPrompt: "Plan the work.",
      selectedModel: null,
    });

    expect(parsed).toEqual({
      externalSessionId: "obp-session-2",
      role: "planner",
      startedAt: "2026-02-18T17:11:00.000Z",
      runtimeKind: "opencode",
      runnerId: RUNNER_ID,
      workingDirectory: "/repo",
      selectedModel: null,
    });
  });

  test("agent session record rejects blank canonical session identity", () => {
    const result = agentSessionRecordSchema.safeParse({
      externalSessionId: " ",
      role: "planner",
      startedAt: "2026-02-18T17:11:00.000Z",
      runtimeKind: "opencode",
      runnerId: RUNNER_ID,
      workingDirectory: "/repo",
      selectedModel: null,
    });

    expect(result.success).toBe(false);
  });

  test("agent session record rejects blank working directory", () => {
    const result = agentSessionRecordSchema.safeParse({
      externalSessionId: "obp-session-2",
      role: "planner",
      startedAt: "2026-02-18T17:11:00.000Z",
      runtimeKind: "opencode",
      runnerId: RUNNER_ID,
      workingDirectory: " ",
      selectedModel: null,
    });

    expect(result.success).toBe(false);
  });

  test("agent session stop target parses durable session identity", () => {
    const parsed = agentSessionStopTargetSchema.parse({
      workspaceId: "repo",
      runnerId: RUNNER_ID,
      taskId: "task-1",
      externalSessionId: "external-session-1",
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktrees/task-1",
    });

    expect(parsed).toEqual({
      workspaceId: "repo",
      runnerId: RUNNER_ID,
      taskId: "task-1",
      externalSessionId: "external-session-1",
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktrees/task-1",
    });
    const { workspaceId: _workspaceId, ...missingWorkspace } = parsed;
    expect(agentSessionStopTargetSchema.safeParse(missingWorkspace).success).toBe(false);
  });

  test("agent session approval request accepts recursive metadata values", () => {
    const parsed = agentSessionApprovalRequestSchema.parse({
      requestId: "perm-1",
      requestType: "command_execution",
      title: "Approve command",
      command: { command: "bun test" },
      metadata: {
        command: "bun test",
        retryCount: 2,
        approved: false,
        context: {
          cwd: "/repo",
          env: {
            CI: "1",
          },
        },
        targets: ["packages/core", { kind: "file", path: "src/index.ts" }, null],
      },
    });

    expect(parsed.metadata).toEqual({
      command: "bun test",
      retryCount: 2,
      approved: false,
      context: {
        cwd: "/repo",
        env: {
          CI: "1",
        },
      },
      targets: ["packages/core", { kind: "file", path: "src/index.ts" }, null],
    });
    expect(parsed.command).toEqual({ command: "bun test" });
  });

  test("repo config rejects missing runtime-bearing defaults", () => {
    expect(
      repoConfigSchema.parse({
        workspaceId: "repo",
        workspaceName: "Repo",
        checkout: { runnerId: RUNNER_ID, repoPath: "/repo" },
        defaultTargetBranch: { remote: "origin", branch: "main" },
        branchPrefix: "obp",
        hooks: { beforeWorktreeRemoval: [] },
      }),
    ).toMatchObject({ workspaceId: "repo" });

    expect(() =>
      repoConfigSchema.parse({
        ...baseRepoConfigInput,
        branchPrefix: "obp",
        hooks: { beforeWorktreeRemoval: [] },
        agentDefaults: {
          spec: {
            providerId: "openai",
            modelId: "gpt-5",
          },
        },
      }),
    ).toThrow();

    expect(() =>
      repoConfigSchema.parse({
        ...baseRepoConfigInput,
        branchPrefix: "obp",
        hooks: { beforeWorktreeRemoval: [] },
        defaultModel: {
          providerId: "openai",
          modelId: "gpt-5",
        },
      }),
    ).toThrow();
  });

  test("agent session record rejects missing runtime metadata", () => {
    expect(() =>
      agentSessionRecordSchema.parse({
        externalSessionId: "obp-session-3",
        role: "planner",
        startedAt: "2026-02-18T17:11:00.000Z",
        runnerId: RUNNER_ID,
        workingDirectory: "/repo",
      }),
    ).toThrow();

    expect(() =>
      agentSessionRecordSchema.parse({
        externalSessionId: "obp-session-4",
        role: "planner",
        startedAt: "2026-02-18T17:11:00.000Z",
        runtimeKind: "opencode",
        runnerId: RUNNER_ID,
        workingDirectory: "/repo",
        selectedModel: {
          providerId: "openai",
          modelId: "gpt-5",
        },
      }),
    ).toThrow();
  });
});
