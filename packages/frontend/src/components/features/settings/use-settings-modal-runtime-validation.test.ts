import { describe, expect, test } from "bun:test";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  createDefaultAutopilotSettings,
  DEFAULT_AGENT_RUNTIMES,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type SettingsSnapshot,
} from "@openducktor/contracts";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import { buildRuntimeAvailabilityValidationState } from "./use-settings-modal-runtime-validation";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

const createSnapshot = (): SettingsSnapshot =>
  createSettingsSnapshotFixture({
    autopilot: createDefaultAutopilotSettings(),
    agentRuntimes: {
      opencode: {
        defaults: { rules: [] },
        roleOverrides: {},
        enabled: true,
        executablePath: "/bin/opencode",
      },
      codex: { ...DEFAULT_AGENT_RUNTIMES.codex, enabled: false },
      claude: { enabled: false, executablePath: "", defaults: {}, roleOverrides: {} },
      antigravity: {
        enabled: false,
        executablePath: "",
        defaults: { mode: "auto" },
        roleOverrides: {},
      },
    },
    workspaces: {
      repo: {
        workspaceId: "repo",
        workspaceName: "Repo",
        environment: {},
        checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
        branchPrefix: "odt",
        defaultModel: {
          runtimeKind: "codex",
          providerId: "codex",
          modelId: "gpt-5.4",
          variant: "medium",
          profileId: "",
        },
        defaultTargetBranch: { remote: "origin", branch: "main" },
        git: {},
        hooks: { beforeWorktreeRemoval: [] },
        actions: { items: [], defaultActionId: null },
        worktreeCopyPaths: [],
        promptOverrides: {},
        promptAppends: {},
        agentDefaults: {
          build: {
            runtimeKind: "codex",
            providerId: "codex",
            modelId: "gpt-5.4",
            variant: "medium",
            profileId: "",
          },
        },
      },
    },
  });

describe("settings runtime availability validation", () => {
  test("warns about disabled optional defaults without blocking settings", () => {
    const validation = buildRuntimeAvailabilityValidationState({
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
      snapshotDraft: createSnapshot(),
    });

    expect(validation.warningsByWorkspaceId).toEqual({
      repo: [
        'Default Model runtime "Codex" is disabled.',
        'build agent runtime "Codex" is disabled.',
      ],
    });
    expect(validation.totalErrorCount).toBe(0);
  });

  test("warns when the runtime of the naming model is disabled", () => {
    const snapshotDraft = createSnapshot();
    const repo = snapshotDraft.workspaces.repo;
    if (!repo) throw new Error("Expected the repo fixture");
    snapshotDraft.workspaces.repo = {
      ...repo,
      defaultModel: undefined,
      agentDefaults: {},
      namingModel: { runtimeKind: "codex", providerId: "codex", modelId: "gpt-5.4-mini" },
    };

    const validation = buildRuntimeAvailabilityValidationState({
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
      snapshotDraft,
    });

    expect(validation.warningsByWorkspaceId).toEqual({
      repo: ['Naming model runtime "Codex" is disabled.'],
    });
    expect(validation.totalErrorCount).toBe(0);
  });

  test("does not require a runtime while runtime definitions are unavailable", () => {
    const validation = buildRuntimeAvailabilityValidationState({
      runtimeDefinitions: [],
      snapshotDraft: createSnapshot(),
    });

    expect(validation.totalErrorCount).toBe(0);
  });

  test("warns about all disabled optional defaults when every runtime is disabled", () => {
    const snapshotDraft = createSnapshot();
    snapshotDraft.agentRuntimes.opencode.enabled = false;

    const validation = buildRuntimeAvailabilityValidationState({
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
      snapshotDraft,
    });

    expect(validation.warningsByWorkspaceId).toEqual({
      repo: [
        'Default Model runtime "Codex" is disabled.',
        'build agent runtime "Codex" is disabled.',
      ],
    });
    expect(validation.totalErrorCount).toBe(0);
  });

  test("reports an enabled runtime whose saved executable path is invalid", () => {
    const snapshotDraft = createSnapshot();
    snapshotDraft.agentRuntimes.codex = {
      ...snapshotDraft.agentRuntimes.codex,
      enabled: true,
      executablePath: "/bin/codex",
    };
    const validation = buildRuntimeAvailabilityValidationState({
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
      snapshotDraft,
      runtimeExecutableResults: [
        {
          kind: "opencode",
          path: "/bin/opencode",
          requestedPath: "/bin/opencode",
          ok: false,
          version: null,
          error: "Executable does not exist: /bin/opencode",
        },
        {
          kind: "codex",
          path: "/bin/codex",
          requestedPath: "/bin/codex",
          ok: true,
          version: "codex-cli 1.0.0",
          error: null,
        },
      ],
    });

    expect(validation.runtimeExecutableErrors).toEqual([
      "Executable does not exist: /bin/opencode",
    ]);
    expect(validation.totalErrorCount).toBe(1);
  });

  test("does not accept a valid result for a previous executable path", () => {
    const validation = buildRuntimeAvailabilityValidationState({
      runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
      snapshotDraft: createSnapshot(),
      runtimeExecutableResults: [
        {
          kind: "opencode",
          path: "/previous/opencode",
          requestedPath: "/previous/opencode",
          ok: true,
          version: "1.0.0",
          error: null,
        },
      ],
    });

    expect(validation.runtimeExecutableErrors).toEqual(["OpenCode needs a valid executable path."]);
  });
});
