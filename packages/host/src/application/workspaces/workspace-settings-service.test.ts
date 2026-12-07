import type { ReadWorkflowSettingsSource } from "./task-workflow-settings";
import { builtinWorkflowSettingsOwners } from "../../test-support/task-workflows";
import { testWorkflowSettings } from "../../test-support/task-workflows";
import { withSettingsConfigMutationTestMethods } from "../../test-support/settings-config-mutations";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { withTaskWorkflowSettings } from "./task-workflow-settings";
import { saveSettingsSnapshot } from "../../test-support/save-settings-snapshot";
import { createOpenCodeCreationSettings } from "./opencode-creation-settings";
import { createClaudeLaunchPolicy } from "../runtimes/claude-launch-policy";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_CHAT_SETTINGS,
  DEFAULT_ANTIGRAVITY_RUNTIME_POLICY,
  DEFAULT_CODEX_RUNTIME_POLICY,
  type GlobalConfig,
  type RepoConfig,
  type SettingsSnapshotSaveInput,
  settingsSnapshotSaveInputSchema,
  workflowDefinitionSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { createSettingsConfigAdapter } from "../../adapters/settings/settings-config-adapter";
import { createSharedSettingsFixture } from "../../test-support/shared-settings-fixture";
import {
  createTestRuntimeProfileService,
  defaultRuntimeProfilesFromAgentRuntimes,
} from "../../test-support/runtime-profile-test-support";
import { HostOperationError } from "../../effect/host-errors";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import { createWorkspaceSettingsService as createEffectWorkspaceSettingsService } from "./workspace-settings-service";
import type {
  SettingsWriteResult,
  WorkspaceSettingsError,
  WorkspaceSettingsService,
} from "./workspace-settings-model";
import { BUILTIN_ROLES, specPlanBuildWorkflow, createTaskWorkflow } from "@openducktor/workflows";
import { createSpecPlanBuildNotificationSettings } from "@openducktor/workflows/test-support";

const createWorkspaceSettingsService = (
  settingsConfig: SettingsConfigPort,
  workflowSettings: ReadWorkflowSettingsSource = testWorkflowSettings(builtinTaskWorkflows),
) =>
  createEffectWorkspaceSettingsService(
    settingsConfig,
    workflowSettings,
    createTestRuntimeProfileService({ settingsConfig }),
  );
const saveWith = <A, E>(
  service: WorkspaceSettingsService,
  edits: SettingsSnapshotSaveInput,
  commit: (
    write: Effect.Effect<SettingsWriteResult, WorkspaceSettingsError>,
  ) => Effect.Effect<A, E>,
) =>
  service
    .prepareSettingsSnapshot(edits)
    .pipe(Effect.flatMap((prepared) => service.saveSettingsSnapshotWith(prepared, commit)));
type FakeSettingsConfigPort = SettingsConfigPort & {
  writtenConfigs: GlobalConfig[];
};
const repoConfig = (workspaceId: string, repoPath: string): RepoConfig => ({
  workspaceId,
  workspaceName: workspaceId,
  repoPath,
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
});
const globalConfig = (overrides: Partial<GlobalConfig> = {}): GlobalConfig => ({
  customAgentRoles: [],
  version: 4,
  system: {},
  theme: "light",
  git: { defaultMergeMethod: "merge_commit", removeWorktreeOnClose: true },
  general: { openAgentStudioTabOnBackgroundSessionStart: true },
  appearance: DEFAULT_APPEARANCE_SETTINGS,
  chat: DEFAULT_CHAT_SETTINGS,
  reusablePrompts: [],
  kanban: { doneVisibleDays: 1, emptyColumnDisplay: "show", taskCardView: "normal" },
  autopilot: {
    alwaysStartQaReviewsFresh: false,
    rules: [
      {
        workflowId: "openducktor-spec-plan-build",
        eventId: "taskProgressedToSpecReady",
        actionIds: [],
      },
      {
        workflowId: "openducktor-spec-plan-build",
        eventId: "taskProgressedToReadyForDev",
        actionIds: [],
      },
      {
        workflowId: "openducktor-spec-plan-build",
        eventId: "taskProgressedToAiReview",
        actionIds: [],
      },
      {
        workflowId: "openducktor-spec-plan-build",
        eventId: "taskRejectedByQa",
        actionIds: [],
      },
      {
        workflowId: "openducktor-spec-plan-build",
        eventId: "taskProgressedToHumanReview",
        actionIds: [],
      },
    ],
  },
  notifications: createSpecPlanBuildNotificationSettings(),
  remoteAccess: { enabled: false, configuration: null },
  agentRuntimes: {
    opencode: {
      defaults: { rules: [] },
      roleOverrides: {},
      enabled: true,
      executablePath: "/bin/opencode",
    },
    codex: {
      enabled: false,
      executablePath: "/bin/codex",
      defaults: { ...DEFAULT_CODEX_RUNTIME_POLICY },
      roleOverrides: {},
    },
    claude: { enabled: false, executablePath: "/bin/claude", defaults: {}, roleOverrides: {} },
    antigravity: {
      enabled: false,
      executablePath: "/bin/agy",
      defaults: { ...DEFAULT_ANTIGRAVITY_RUNTIME_POLICY },
      roleOverrides: {},
    },
  },
  agentModelFavorites: [],
  workspaces: {},
  workspaceOrder: [],
  recentWorkspaces: [],
  globalPromptOverrides: {},
  globalPromptAppends: {},
  ...overrides,
});
const createFakeSettingsConfig = ({
  config = createDefaultGlobalConfig(),
  existingPaths = new Set<string>(),
  canonicalPaths = {},
  beforeWrite,
}: {
  config?: GlobalConfig;
  existingPaths?: Set<string>;
  canonicalPaths?: Record<string, string>;
  beforeWrite?: (nextConfig: GlobalConfig) => Promise<void>;
} = {}): FakeSettingsConfigPort => {
  const writtenConfigs: GlobalConfig[] = [];
  let currentConfig = config;
  const port: SettingsConfigPort & {
    writtenConfigs: GlobalConfig[];
  } = withSettingsConfigMutationTestMethods({
    writtenConfigs,
    readConfig() {
      return Effect.tryPromise({
        try: async () => {
          return currentConfig;
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    updateConfig(change) {
      return Effect.tryPromise({
        try: async () => {
          const nextConfig = change(
            structuredClone(currentConfig),
            Object.values(structuredClone(currentConfig).workspaces),
          );
          await beforeWrite?.(nextConfig);
          writtenConfigs.push(nextConfig);
          currentConfig = nextConfig;
          return nextConfig;
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    defaultWorktreeBasePath(workspaceId: string) {
      return `/home/dev/.openducktor/worktrees/${workspaceId}`;
    },
    defaultRepoWorktreeBasePath(repoPath: string) {
      return `/home/dev/.openducktor/worktrees/${repoPath.split("/").at(-1) ?? "repo"}`;
    },
    resolveConfiguredPath(rawPath: string) {
      return rawPath === "~/worktrees" ? "/home/dev/worktrees" : rawPath.trim();
    },
    canonicalizePath(rawPath: string) {
      return Effect.tryPromise({
        try: async () => {
          return canonicalPaths[rawPath] ?? rawPath;
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    pathExists(path: string) {
      return Effect.succeed(existingPaths.has(path));
    },
    join(...paths: string[]) {
      return paths.join("/").replaceAll(/\/+/g, "/");
    },
  });

  return port;
};
describe("createWorkspaceSettingsService", () => {
  test("rejects unknown workflow roles before settings runtime review and writes", async () => {
    const port = createFakeSettingsConfig({ config: globalConfig() });
    const service = createWorkspaceSettingsService(port);
    let reviewed = false;
    await expect(
      Effect.runPromise(
        saveWith(
          service,
          settingsSnapshotSaveInputSchema.parse({
            global: {
              agentRuntimes: {
                codex: {
                  enabled: true,
                  roleOverrides: { create: { unknown: { sandboxMode: "workspace-write" } } },
                },
              },
            },
          }),
          (write) => {
            reviewed = true;
            return write;
          },
        ),
      ),
    ).rejects.toThrow('Unknown role "unknown"');
    expect(reviewed).toBe(false);
    expect(port.writtenConfigs).toEqual([]);
  });
  test("legacy registrations with one repository path require an explicit workspace ID", async () => {
    const service = createWorkspaceSettingsService(
      createFakeSettingsConfig({
        config: globalConfig({
          workspaces: { alpha: repoConfig("alpha", "/same"), beta: repoConfig("beta", "/same") },
        }),
      }),
    );
    await expect(Effect.runPromise(service.getRepoConfigByRepoPath("/same"))).rejects.toThrow(
      "Use a workspace ID",
    );
    expect((await Effect.runPromise(service.getRepoConfig("beta"))).workspaceId).toBe("beta");
    await Effect.runPromise(
      saveSettingsSnapshot(service, { global: { chat: { showThinkingMessages: true } } }),
    );
    expect(
      Object.keys((await Effect.runPromise(service.getSettingsSnapshot())).workspaces),
    ).toEqual(["alpha", "beta"]);
  });
  test("validates a changed repository path before writing and keeps its canonical path", async () => {
    const port = createFakeSettingsConfig({
      config: globalConfig({
        workspaces: { alpha: repoConfig("alpha", "/old"), beta: repoConfig("beta", "/beta") },
      }),
      existingPaths: new Set(["/new", "/new/.git"]),
      canonicalPaths: { "/new": "/canonical/new" },
    });
    const service = createWorkspaceSettingsService(port);
    await expect(
      Effect.runPromise(
        saveSettingsSnapshot(service, {
          global: { chat: { showThinkingMessages: true } },
          workspaces: { alpha: { expectedRepoPath: "/old", repoPath: "/missing" } },
        }),
      ),
    ).rejects.toThrow("Workspace path does not exist");
    expect(port.writtenConfigs).toHaveLength(0);
    await Effect.runPromise(
      saveSettingsSnapshot(service, {
        workspaces: {
          alpha: {
            expectedRepoPath: "/old",
            repoPath: "/new",
            workspaceName: "Renamed",
            abbreviation: { type: "set", value: "NEW" },
          },
        },
      }),
    );
    const snapshot = await Effect.runPromise(service.getSettingsSnapshot());
    expect(snapshot.workspaces.alpha).toMatchObject({
      repoPath: "/canonical/new",
      workspaceName: "Renamed",
      abbreviation: "NEW",
    });
    expect(snapshot.workspaces.beta?.repoPath).toBe("/beta");
    expect(snapshot.chat.showThinkingMessages).toBe(false);
  });

  test("a workspace path change during a save rejects the old expected path without a write", async () => {
    const port = createFakeSettingsConfig({
      config: globalConfig({ workspaces: { alpha: repoConfig("alpha", "/old") } }),
    });
    const service = createWorkspaceSettingsService(port);
    await expect(
      Effect.runPromise(
        saveWith(
          service,
          {
            workspaces: { alpha: { expectedRepoPath: "/old", branchPrefix: "new-prefix" } },
          },
          (write) =>
            Effect.gen(function* () {
              yield* port.updateConfig((current) => ({
                ...current,
                workspaces: {
                  ...current.workspaces,
                  alpha: { ...current.workspaces.alpha!, repoPath: "/another-host" },
                },
              }));
              return yield* write;
            }),
        ),
      ),
    ).rejects.toThrow("repository path changed");
    expect(port.writtenConfigs).toHaveLength(1);
    expect(port.writtenConfigs[0]?.workspaces.alpha).toMatchObject({
      repoPath: "/another-host",
      branchPrefix: "odt",
    });
  });

  test("rebases edited fields and keyed records without replacing another host's changes", async () => {
    const initial = globalConfig({
      workspaces: {
        alpha: { ...repoConfig("alpha", "/repos/alpha"), worktreeBasePath: "/old/worktrees" },
        beta: repoConfig("beta", "/repos/beta"),
      },
      customAgentRoles: [{ id: "reviewer", name: "Reviewer", systemPrompt: "Old prompt" }],
      autopilot: {
        alwaysStartQaReviewsFresh: false,
        rules: [
          {
            workflowId: "openducktor-spec-plan-build",
            eventId: "taskProgressedToAiReview",
            actionIds: ["startBuilder"],
          },
          {
            workflowId: "other",
            eventId: "taskProgressedToAiReview",
            actionIds: ["startReviewQaFeedbacks"],
          },
        ],
      },
    });
    const port = createFakeSettingsConfig({ config: initial });
    const otherWorkflow = createTaskWorkflow(
      workflowDefinitionSchema.parse({ ...specPlanBuildWorkflow.definition, id: "other" }),
      specPlanBuildWorkflow.workflowTemplates,
      BUILTIN_ROLES,
    );
    const service = createWorkspaceSettingsService(port, () =>
      Effect.succeed({
        latest: [specPlanBuildWorkflow, otherWorkflow],
        roles: builtinWorkflowSettingsOwners.roles,
      }),
    );
    await Effect.runPromise(
      saveWith(
        service,
        {
          global: { git: { defaultMergeMethod: "squash" } },
          workspaces: {
            alpha: {
              expectedRepoPath: "/repos/alpha",
              worktreeBasePath: { type: "clear" },
              defaultTargetBranch: { remote: { type: "clear" } },
            },
          },
          customAgentRoles: { update: { reviewer: { name: "Code reviewer" } } },
          autopilot: {
            rules: [
              {
                workflowId: "openducktor-spec-plan-build",
                eventId: "taskProgressedToAiReview",
                actionIds: ["startQa"],
              },
            ],
          },
        },
        (write) =>
          Effect.gen(function* () {
            yield* port.updateConfig((current) => ({
              ...current,
              git: { ...current.git, removeWorktreeOnClose: false },
              customAgentRoles: [
                { ...current.customAgentRoles[0]!, systemPrompt: "Another host's prompt" },
              ],
              workspaces: {
                ...current.workspaces,
                beta: { ...current.workspaces.beta!, branchPrefix: "beta-new" },
              },
            }));
            return yield* write;
          }),
      ),
    );
    const saved = await Effect.runPromise(service.getSettingsSnapshot());
    expect(saved.git).toEqual({ defaultMergeMethod: "squash", removeWorktreeOnClose: false });
    expect(saved.customAgentRoles).toEqual([
      { id: "reviewer", name: "Code reviewer", systemPrompt: "Another host's prompt" },
    ]);
    expect(saved.workspaces.alpha?.worktreeBasePath).toBeUndefined();
    expect(saved.workspaces.alpha?.defaultTargetBranch).toEqual({ branch: "main" });
    expect(saved.workspaces.beta?.branchPrefix).toBe("beta-new");
    expect(
      saved.autopilot.rules.filter((rule) => rule.eventId === "taskProgressedToAiReview"),
    ).toEqual([
      {
        workflowId: "openducktor-spec-plan-build",
        eventId: "taskProgressedToAiReview",
        actionIds: ["startQa"],
      },
      {
        workflowId: "other",
        eventId: "taskProgressedToAiReview",
        actionIds: ["startReviewQaFeedbacks"],
      },
    ]);
  });

  test("a changed runtime settings base rejects the reviewed save before it writes", async () => {
    const port = createFakeSettingsConfig({ config: globalConfig() });
    const service = createWorkspaceSettingsService(port);
    const edits = settingsSnapshotSaveInputSchema.parse({
      global: { agentRuntimes: { codex: { enabled: true } } },
    });
    await expect(
      Effect.runPromise(
        saveWith(service, edits, (write) =>
          Effect.gen(function* () {
            yield* port.updateConfig((current) => ({
              ...current,
              agentRuntimes: {
                ...current.agentRuntimes,
                codex: { ...current.agentRuntimes.codex, executablePath: "/another/codex" },
              },
            }));
            return yield* write;
          }),
        ),
      ),
    ).rejects.toThrow("Preview and save settings again");
    expect(port.writtenConfigs).toHaveLength(1);
    expect(port.writtenConfigs[0]?.agentRuntimes.codex).toMatchObject({
      enabled: false,
      executablePath: "/another/codex",
    });
  });
  test("saves role additions, edits, and deletions with the settings snapshot", async () => {
    const existing = { id: "review", name: "Reviewer", systemPrompt: "Review code." };
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({ customAgentRoles: [existing] }),
    });
    const service = createWorkspaceSettingsService(settingsConfig);
    const snapshot = await Effect.runPromise(service.getSettingsSnapshot());
    expect(snapshot.customAgentRoles).toEqual([existing]);
    const updated = { ...existing, name: "Code reviewer", systemPrompt: "Review the diff." };
    const added = { id: "research", name: "Researcher", systemPrompt: "Cite sources." };
    await Effect.runPromise(
      saveSettingsSnapshot(service, { ...snapshot, customAgentRoles: [updated, added] }),
    );
    expect(await Effect.runPromise(service.listCustomAgentRoles())).toEqual([updated, added]);
    await Effect.runPromise(
      saveSettingsSnapshot(service, { ...snapshot, customAgentRoles: [added] }),
    );
    const fresh = await Effect.runPromise(service.getSettingsSnapshot());
    expect(fresh.customAgentRoles).toEqual([added]);
    expect(settingsConfig.writtenConfigs).toHaveLength(2);
    expect(settingsConfig.writtenConfigs[1]?.reusablePrompts).toEqual(snapshot.reusablePrompts);
  });

  test("a save without Autopilot rules keeps the rules that another client saved", async () => {
    const settingsConfig = createFakeSettingsConfig({ config: globalConfig() });
    const service = createWorkspaceSettingsService(settingsConfig);
    // This client loaded the rules before another client enabled QA.
    const { autopilot: _staleAutopilot, ...staleSnapshot } = await Effect.runPromise(
      service.getSettingsSnapshot(),
    );
    const otherClient = await Effect.runPromise(service.getSettingsSnapshot());
    const enabled = {
      ...otherClient.autopilot,
      rules: otherClient.autopilot.rules.map((rule) =>
        rule.eventId === "taskProgressedToAiReview"
          ? { ...rule, actionIds: ["startQa" as const] }
          : rule,
      ),
    };
    await Effect.runPromise(saveSettingsSnapshot(service, { ...otherClient, autopilot: enabled }));

    await Effect.runPromise(
      saveSettingsSnapshot(service, {
        ...staleSnapshot,
        chat: { ...staleSnapshot.chat, showThinkingMessages: true },
      }),
    );

    const fresh = await Effect.runPromise(service.getSettingsSnapshot());
    expect(fresh.autopilot).toEqual(enabled);
    expect(fresh.chat.showThinkingMessages).toBe(true);
  });

  test("rejects invalid role drafts before writing any settings", async () => {
    const settingsConfig = createFakeSettingsConfig({ config: globalConfig() });
    const service = createWorkspaceSettingsService(settingsConfig);
    const snapshot = await Effect.runPromise(service.getSettingsSnapshot());
    const role = { id: "one", name: "Reviewer", systemPrompt: "Review." };
    for (const customAgentRoles of [
      [{ ...role, name: " " }],
      [{ ...role, systemPrompt: "" }],
      [role, { ...role, id: "two", name: " REVIEWER " }],
      [role, { ...role, name: "Researcher" }],
    ]) {
      await expect(
        Effect.runPromise(saveSettingsSnapshot(service, { ...snapshot, customAgentRoles })),
      ).rejects.toThrow();
    }
    expect(settingsConfig.writtenConfigs).toEqual([]);
  });

  test("reports a settings schema failure as a readable validation message", async () => {
    const role = { id: "one", name: "Reviewer", systemPrompt: "Review." };
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({ customAgentRoles: [role] }),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    const error = await Effect.runPromise(
      Effect.flip(
        saveSettingsSnapshot(service, { customAgentRoles: { create: [{ ...role, id: "two" }] } }),
      ),
    );

    expect(error).toMatchObject({ _tag: "HostValidationError" });
    expect(error.message).toBe("1: Custom Agent Role IDs and names must be unique.");
  });

  test("a failed settings write leaves saved roles unchanged", async () => {
    const role = { id: "one", name: "Reviewer", systemPrompt: "Review." };
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({ customAgentRoles: [role] }),
      beforeWrite: async () => {
        throw new Error("Disk is full");
      },
    });
    const service = createWorkspaceSettingsService(settingsConfig);
    const snapshot = await Effect.runPromise(service.getSettingsSnapshot());
    await expect(
      Effect.runPromise(saveSettingsSnapshot(service, { ...snapshot, customAgentRoles: [] })),
    ).rejects.toThrow("Disk is full");
    expect((await Effect.runPromise(service.getSettingsSnapshot())).customAgentRoles).toEqual([
      role,
    ]);
    expect(settingsConfig.writtenConfigs).toEqual([]);
  });

  test("a failed OpenCode settings write keeps the saved creation rules", async () => {
    const config = globalConfig();
    config.agentRuntimes.opencode.defaults.rules = [
      { permission: "bash", pattern: "*", action: "ask" },
    ];
    const port = createFakeSettingsConfig({
      config,
      beforeWrite: async () => {
        throw new Error("Disk full");
      },
    });
    const service = createWorkspaceSettingsService(port);
    const draft = await Effect.runPromise(service.getSettingsSnapshot());
    draft.agentRuntimes.opencode.defaults.rules = [
      { permission: "bash", pattern: "*", action: "allow" },
    ];
    await expect(Effect.runPromise(saveSettingsSnapshot(service, draft))).rejects.toThrow(
      "Disk full",
    );
    expect(port.writtenConfigs).toEqual([]);
    expect(
      await Effect.runPromise(
        createOpenCodeCreationSettings(port).resolve({ kind: "repository", workspaceId: "repo-b" }),
      ),
    ).toEqual({ defaults: config.agentRuntimes.opencode.defaults.rules, role: [] });
    expect(draft.agentRuntimes.opencode.defaults.rules[0]?.action).toBe("allow");
  });
  test("Claude tool choices survive a restart and failed writes keep the prior launch policy", async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), "odt-claude-tool-settings-"));
    const configPath = path.join(tempDir, "config.json");
    const fixture = await createSharedSettingsFixture({ configPath });
    try {
      const port = fixture.settingsConfig;
      const service = createWorkspaceSettingsService(port);
      const draft = await Effect.runPromise(service.getSettingsSnapshot());
      draft.agentRuntimes.claude.defaults.toolAvailability = { Artifact: true, RetiredTool: false };
      draft.agentRuntimes.claude.roleOverrides.qa = {
        toolAvailability: {},
        sandbox: { enabled: true },
      };
      await Effect.runPromise(saveSettingsSnapshot(service, draft));
      const restarted = createWorkspaceSettingsService(
        createSettingsConfigAdapter({ configPath, sharedSettings: fixture.database }),
      );
      const saved = await Effect.runPromise(restarted.getSettingsSnapshot());
      expect(saved.agentRuntimes.claude).toEqual(draft.agentRuntimes.claude);
      const failingPort: SettingsConfigPort = {
        ...port,
        applyConfigChange: () =>
          Effect.fail(
            new HostOperationError({
              operation: "config.write",
              message: "Disk full. Free disk space and retry.",
            }),
          ),
      };
      saved.agentRuntimes.claude.defaults.toolAvailability = { Artifact: false };
      await expect(
        Effect.runPromise(saveSettingsSnapshot(createWorkspaceSettingsService(failingPort), saved)),
      ).rejects.toThrow("Disk full");
      const policy = await Effect.runPromise(
        createClaudeLaunchPolicy(failingPort).resolve({ role: null }),
      );
      expect(policy.toolAvailability).toEqual({ Artifact: true, RetiredTool: false });
      expect(saved.agentRuntimes.claude.defaults.toolAvailability).toEqual({ Artifact: false });
      expect(
        (await Effect.runPromise(createClaudeLaunchPolicy(port).resolve({ role: "qa" })))
          .toolAvailability,
      ).toEqual({});
    } finally {
      await fixture.cleanup();
      await rm(tempDir, { recursive: true, force: true });
    }
  });
  test("persists the Autopilot fresh QA setting through a new settings read", async () => {
    const settingsConfig = createFakeSettingsConfig({ config: globalConfig() });
    const service = createWorkspaceSettingsService(settingsConfig);
    const snapshot = await Effect.runPromise(service.getSettingsSnapshot());

    await Effect.runPromise(
      saveSettingsSnapshot(service, {
        ...snapshot,
        autopilot: {
          ...snapshot.autopilot,
          alwaysStartQaReviewsFresh: true,
        },
      }),
    );

    expect(settingsConfig.writtenConfigs).toHaveLength(1);
    expect(settingsConfig.writtenConfigs[0]?.autopilot.alwaysStartQaReviewsFresh).toBe(true);
    await expect(Effect.runPromise(service.getSettingsSnapshot())).resolves.toMatchObject({
      autopilot: { alwaysStartQaReviewsFresh: true },
    });
  });

  test("rejects invalid preferences and propagates disk failures without publishing new state", async () => {
    const settingsConfig = createFakeSettingsConfig({ config: globalConfig() });
    const service = createWorkspaceSettingsService(settingsConfig);
    const snapshot = await Effect.runPromise(service.getSettingsSnapshot());
    const invalid = { preferredOpenInToolId: "unknown" };
    const result = await Effect.runPromise(
      // @ts-expect-error Verify validation for an untyped caller.
      Effect.result(saveSettingsSnapshot(service, { ...snapshot, system: invalid })),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") expect(result.failure._tag).toBe("HostValidationError");
    expect(settingsConfig.writtenConfigs).toHaveLength(0);
    const failure = new HostOperationError({
      operation: "config.write",
      message: "Config directory is read-only",
    });
    const failingService = createWorkspaceSettingsService({
      ...settingsConfig,
      updateConfig: () => Effect.fail(failure),
      applyConfigChange: () => Effect.fail(failure),
    });
    const failedWrite = await Effect.runPromise(
      Effect.result(
        saveSettingsSnapshot(failingService, {
          ...snapshot,
          system: { preferredOpenInToolId: "zed" },
        }),
      ),
    );
    expect(failedWrite._tag).toBe("Failure");
    if (failedWrite._tag === "Failure") expect(failedWrite.failure).toBe(failure);
    expect((await Effect.runPromise(failingService.getSettingsSnapshot())).system).toEqual({});
  });

  test("serializes full settings saves with theme and grouping writes", async () => {
    let release!: () => void;
    let started!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writing = new Promise<void>((resolve) => {
      started = resolve;
    });
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig(),
      beforeWrite: async (config) => {
        if (config.theme === "dark" && !config.system.preferredOpenInToolId) {
          started();
          await held;
        }
      },
    });
    const service = createWorkspaceSettingsService(settingsConfig);
    const snapshot = await Effect.runPromise(service.getSettingsSnapshot());
    const themeWrite = Effect.runPromise(service.setTheme("dark"));
    await writing;
    const preferenceWrite = Effect.runPromise(
      saveSettingsSnapshot(service, { ...snapshot, system: { preferredOpenInToolId: "zed" } }),
    );
    const groupingWrite = Effect.runPromise(service.updateSidebarSessionGrouping("none"));
    release();
    await Promise.all([themeWrite, preferenceWrite, groupingWrite]);
    expect(settingsConfig.writtenConfigs.at(-1)).toMatchObject({
      theme: "dark",
      system: { preferredOpenInToolId: "zed" },
      appearance: { sidebarSessionGrouping: "none" },
    });
  });

  test("full settings saves set and clear the system preference", async () => {
    const settingsConfig = createFakeSettingsConfig({ config: globalConfig() });
    const service = createWorkspaceSettingsService(settingsConfig);
    const snapshot = await Effect.runPromise(service.getSettingsSnapshot());
    await Effect.runPromise(
      saveSettingsSnapshot(service, {
        ...snapshot,
        system: { preferredOpenInToolId: "zed" },
      }),
    );
    expect((await Effect.runPromise(service.getSettingsSnapshot())).system).toEqual({
      preferredOpenInToolId: "zed",
    });
    await Effect.runPromise(saveSettingsSnapshot(service, { ...snapshot, system: {} }));
    expect((await Effect.runPromise(service.getSettingsSnapshot())).system).toEqual({});
  });

  test("persists the preference across host restarts and omits it when cleared", async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), "openducktor-open-in-"));
    const configPath = path.join(tempDir, "config.json");
    const fixture = await createSharedSettingsFixture({ configPath });
    try {
      const service = createWorkspaceSettingsService(fixture.settingsConfig);
      const snapshot = await Effect.runPromise(service.getSettingsSnapshot());
      await Effect.runPromise(
        saveSettingsSnapshot(service, { ...snapshot, system: { preferredOpenInToolId: "zed" } }),
      );
      const restarted = createWorkspaceSettingsService(
        createSettingsConfigAdapter({ configPath, sharedSettings: fixture.database }),
      );
      expect((await Effect.runPromise(restarted.getSettingsSnapshot())).system).toEqual({
        preferredOpenInToolId: "zed",
      });
      const loaded = await Effect.runPromise(restarted.getSettingsSnapshot());
      await Effect.runPromise(saveSettingsSnapshot(restarted, { ...loaded, system: {} }));
      expect(JSON.parse(await readFile(configPath, "utf8")).system).toEqual({});
    } finally {
      await fixture.cleanup();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("updates only canonical agent model favorites", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        theme: "dark",
        recentWorkspaces: ["repo"],
        agentModelFavorites: [
          { runtimeKind: "claude", providerId: "anthropic", modelId: "claude-opus" },
        ],
      }),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    const snapshot = await Effect.runPromise(
      service.updateAgentModelFavorites([
        { runtimeKind: "opencode", providerId: " openai ", modelId: " gpt-5 " },
        { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
        { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
      ]),
    );

    expect(snapshot).toEqual([
      { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
      { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
    ]);
    expect(settingsConfig.writtenConfigs).toHaveLength(1);
    expect(settingsConfig.writtenConfigs[0]).toMatchObject({
      theme: "dark",
      recentWorkspaces: ["repo"],
      agentModelFavorites: snapshot,
    });
  });

  test("persists sidebar grouping across host restarts without changing other preferences", async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), "openducktor-session-grouping-"));
    const configPath = path.join(tempDir, "config.json");
    const fixture = await createSharedSettingsFixture({ configPath });
    try {
      const service = createWorkspaceSettingsService(fixture.settingsConfig);
      const initial = await Effect.runPromise(service.getSettingsSnapshot());
      expect(initial.appearance.sidebarSessionGrouping).toBe("task");
      await Effect.runPromise(
        saveSettingsSnapshot(service, {
          ...initial,
          appearance: { ...initial.appearance, horizontalScrollbarVisibility: "hide" },
          chat: { ...initial.chat, steerMessagesByDefault: true },
        }),
      );
      await Effect.runPromise(service.setTheme("dark"));
      const saved = await Effect.runPromise(service.updateSidebarSessionGrouping("none"));
      expect(saved).toBe("none");
      const updated = await Effect.runPromise(service.getSettingsSnapshot());
      expect(updated.appearance).toEqual({
        horizontalScrollbarVisibility: "hide",
        sidebarSessionGrouping: "none",
      });
      expect(updated.theme).toBe("dark");
      const restarted = createWorkspaceSettingsService(
        createSettingsConfigAdapter({ configPath, sharedSettings: fixture.database }),
      );
      const reloaded = await Effect.runPromise(restarted.getSettingsSnapshot());
      expect(reloaded.appearance.sidebarSessionGrouping).toBe("none");
      expect(reloaded.chat.steerMessagesByDefault).toBe(true);
      await Effect.runPromise(restarted.updateSidebarSessionGrouping("task"));
      expect(JSON.parse(await readFile(configPath, "utf8")).appearance).toEqual({
        horizontalScrollbarVisibility: "hide",
        sidebarSessionGrouping: "task",
      });
    } finally {
      await fixture.cleanup();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("propagates a failed sidebar grouping write without changing the saved mode", async () => {
    const settingsConfig = createFakeSettingsConfig({ config: globalConfig() });
    const failure = new HostOperationError({
      operation: "config.write",
      message: "Config directory is read-only",
    });
    const service = createWorkspaceSettingsService({
      ...settingsConfig,
      updatePreferences: () => Effect.fail(failure),
      applyConfigChange: () => Effect.fail(failure),
    });
    const result = await Effect.runPromise(
      Effect.result(service.updateSidebarSessionGrouping("none")),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") expect(result.failure).toBe(failure);
    expect(
      (await Effect.runPromise(service.getSettingsSnapshot())).appearance.sidebarSessionGrouping,
    ).toBe("task");
  });

  test("updates only the kanban task card view", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({ theme: "dark", recentWorkspaces: ["repo"] }),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    const snapshot = await Effect.runPromise(service.updateKanbanTaskCardView("compact"));

    expect(snapshot).toBe("compact");
    expect(settingsConfig.writtenConfigs).toHaveLength(1);
    expect(settingsConfig.writtenConfigs[0]).toMatchObject({
      theme: "dark",
      recentWorkspaces: ["repo"],
      kanban: { doneVisibleDays: 1, emptyColumnDisplay: "show", taskCardView: "compact" },
    });
  });

  test("propagates a failed kanban task card view write", async () => {
    const settingsConfig = createFakeSettingsConfig({ config: globalConfig() });
    const failure = new HostOperationError({
      operation: "config.write",
      message: "Config directory is read-only",
    });
    const service = createWorkspaceSettingsService({
      ...settingsConfig,
      updatePreferences: () => Effect.fail(failure),
      applyConfigChange: () => Effect.fail(failure),
    });

    const result = await Effect.runPromise(
      Effect.result(service.updateKanbanTaskCardView("compact")),
    );

    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") expect(result.failure).toBe(failure);
    expect((await Effect.runPromise(service.getSettingsSnapshot())).kanban.taskCardView).toBe(
      "normal",
    );
  });
  test("reloads exact agent model favorites through a fresh disk adapter and service", async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), "openducktor-settings-restart-"));
    const configPath = path.join(tempDir, "config.json");
    const fixture = await createSharedSettingsFixture({ configPath });
    const favorite = {
      runtimeKind: "opencode" as const,
      providerId: "openai",
      modelId: "gpt-5",
    };

    try {
      const firstService = createWorkspaceSettingsService(fixture.settingsConfig);
      await Effect.runPromise(firstService.updateAgentModelFavorites([favorite]));

      const restartedService = createWorkspaceSettingsService(
        createSettingsConfigAdapter({ configPath, sharedSettings: fixture.database }),
      );
      const restartedSnapshot = await Effect.runPromise(restartedService.getSettingsSnapshot());

      expect(restartedSnapshot.agentModelFavorites).toEqual([favorite]);
    } finally {
      await fixture.cleanup();
      await rm(tempDir, { recursive: true, force: true });
    }
  });
  test("lists workspaces in effective order with worktree paths", async () => {
    const service = createWorkspaceSettingsService(
      createFakeSettingsConfig({
        config: globalConfig({
          activeWorkspace: "repo-b",
          workspaceOrder: ["repo-b"],
          workspaces: {
            "repo-a": repoConfig("repo-a", "/repos/a"),
            "repo-b": {
              ...repoConfig("repo-b", "/repos/b"),
              worktreeBasePath: "~/worktrees",
            },
          },
        }),
      }),
    );
    const records = await Effect.runPromise(service.listWorkspaces());
    expect(records.map((record) => record.workspaceId)).toEqual(["repo-b", "repo-a"]);
    expect(records[0]).toMatchObject({
      workspaceId: "repo-b",
      isActive: true,
      configuredWorktreeBasePath: "~/worktrees",
      defaultWorktreeBasePath: "/home/dev/.openducktor/worktrees/repo-b",
      effectiveWorktreeBasePath: "/home/dev/worktrees",
    });
    expect(records[1]?.effectiveWorktreeBasePath).toBe("/home/dev/.openducktor/worktrees/repo-a");
  });
  test("reports the stored abbreviation and tile color and leaves them null when unset", async () => {
    const service = createWorkspaceSettingsService(
      createFakeSettingsConfig({
        config: globalConfig({
          activeWorkspace: "repo-a",
          workspaceOrder: ["repo-a", "repo-b"],
          workspaces: {
            "repo-a": {
              ...repoConfig("repo-a", "/repos/a"),
              abbreviation: "iOS",
              tileColor: "#f08c00",
            },
            "repo-b": repoConfig("repo-b", "/repos/b"),
          },
        }),
      }),
    );

    const records = await Effect.runPromise(service.listWorkspaces());

    expect(records[0]).toMatchObject({
      workspaceId: "repo-a",
      abbreviation: "iOS",
      tileColor: "#f08c00",
    });
    expect(records[1]).toMatchObject({
      workspaceId: "repo-b",
      abbreviation: null,
      tileColor: null,
    });
  });
  test("adds, selects, and reorders configured workspaces", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        workspaces: {
          "repo-a": repoConfig("repo-a", "/repos/a"),
        },
        workspaceOrder: ["repo-a"],
      }),
      existingPaths: new Set(["/repos/b", "/repos/b/.git"]),
      canonicalPaths: {
        "/repos/b": "/canonical/b",
      },
    });
    const service = createWorkspaceSettingsService(settingsConfig);
    const added = await Effect.runPromise(
      service.addWorkspace({
        workspaceId: "repo-b",
        workspaceName: "Repo B",
        repoPath: "/repos/b",
        defaultTargetBranch: { branch: "trunk" },
      }),
    );
    const addedRepoConfig = await Effect.runPromise(service.getRepoConfig("repo-b"));
    const selected = await Effect.runPromise(service.selectWorkspace("repo-a"));
    const reordered = await Effect.runPromise(service.reorderWorkspaces(["repo-b", "repo-a"]));
    expect(added).toMatchObject({
      workspaceId: "repo-b",
      repoPath: "/canonical/b",
      isActive: true,
    });
    expect(addedRepoConfig.defaultModel).toBeUndefined();
    expect(addedRepoConfig.defaultTargetBranch).toEqual({ branch: "trunk" });
    expect(selected).toMatchObject({
      workspaceId: "repo-a",
      isActive: true,
    });
    expect(reordered.map((workspace) => workspace.workspaceId)).toEqual(["repo-b", "repo-a"]);
    expect(settingsConfig.writtenConfigs.at(-1)).toMatchObject({
      activeWorkspace: "repo-a",
      workspaceOrder: ["repo-b", "repo-a"],
      recentWorkspaces: ["repo-a", "repo-b"],
    });
  });
  test("stores an abbreviation and a tile color given at workspace creation", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        workspaces: { "repo-a": repoConfig("repo-a", "/repos/a") },
        workspaceOrder: ["repo-a"],
      }),
      existingPaths: new Set(["/repos/b", "/repos/b/.git"]),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    const added = await Effect.runPromise(
      service.addWorkspace({
        workspaceId: "repo-b",
        workspaceName: "Repo B",
        repoPath: "/repos/b",
        defaultTargetBranch: { branch: "trunk" },
        abbreviation: " iOS ",
        tileColor: "#F08C00",
      }),
    );

    expect(added).toMatchObject({ abbreviation: "iOS", tileColor: "#f08c00" });
    expect(settingsConfig.writtenConfigs.at(-1)?.workspaces["repo-b"]).toMatchObject({
      abbreviation: "iOS",
      tileColor: "#f08c00",
    });
  });
  test("leaves a new workspace on its automatic abbreviation and color when none is given", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        workspaces: { "repo-a": repoConfig("repo-a", "/repos/a") },
        workspaceOrder: ["repo-a"],
      }),
      existingPaths: new Set(["/repos/b", "/repos/b/.git"]),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    const added = await Effect.runPromise(
      service.addWorkspace({
        workspaceId: "repo-b",
        workspaceName: "Repo B",
        repoPath: "/repos/b",
        defaultTargetBranch: { branch: "trunk" },
      }),
    );

    expect(added).toMatchObject({ abbreviation: null, tileColor: null });
  });
  test("rejects a tile color given at workspace creation that is not a hex value", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        workspaces: { "repo-a": repoConfig("repo-a", "/repos/a") },
        workspaceOrder: ["repo-a"],
      }),
      existingPaths: new Set(["/repos/b", "/repos/b/.git"]),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    const failure = await Effect.runPromise(
      Effect.result(
        service.addWorkspace({
          workspaceId: "repo-b",
          workspaceName: "Repo B",
          repoPath: "/repos/b",
          defaultTargetBranch: { branch: "trunk" },
          tileColor: "blue",
        }),
      ),
    );

    expect(failure._tag).toBe("Failure");
    if (failure._tag === "Failure") {
      expect(String(failure.failure.message)).toContain(
        "Tile color must be a 6-digit RGB hex value, such as #3b82f6.",
      );
    }
  });
  test("rejects duplicate workspace repo paths", async () => {
    const service = createWorkspaceSettingsService(
      createFakeSettingsConfig({
        config: globalConfig({
          workspaces: {
            "repo-a": repoConfig("repo-a", "/repos/a"),
          },
        }),
        existingPaths: new Set(["/repos/b", "/repos/b/.git"]),
        canonicalPaths: {
          "/repos/b": "/repos/a",
        },
      }),
    );
    await expect(
      Effect.runPromise(
        service.addWorkspace({
          workspaceId: "repo-b",
          workspaceName: "Repo B",
          repoPath: "/repos/b",
          defaultTargetBranch: { branch: "trunk" },
        }),
      ),
    ).rejects.toThrow("Repository path is already registered to workspace repo-a: /repos/a");
  });
  test("replaces the workspace git settings and keeps the other repository settings", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        workspaces: {
          repo: {
            ...repoConfig("repo", "/repos/repo"),
            hooks: { beforeWorktreeRemoval: ["bun lint"] },
          },
        },
        workspaceOrder: ["repo"],
      }),
    });
    const service = createWorkspaceSettingsService(settingsConfig);
    const git = { provider: { id: "github", enabled: true, autoDetected: false } };

    const updated = await Effect.runPromise(service.updateRepoGitConfig("repo", git));

    const repo = await Effect.runPromise(service.getRepoConfig("repo"));
    expect(updated).toMatchObject({ workspaceId: "repo" });
    expect(repo.git).toEqual(git);
    expect(repo.hooks).toEqual({ beforeWorktreeRemoval: ["bun lint"] });
  });
  test("saves repository actions and keeps them when a later save omits them", async () => {
    const actions: RepoConfig["actions"] = {
      items: [
        {
          id: "dev",
          icon: "play",
          name: "Dev",
          command: "bun run dev",
          runOnWorktreeCreate: false,
          waitBeforeAgentStart: false,
        },
        {
          id: "install",
          icon: "build",
          name: "Install",
          command: "bun install",
          runOnWorktreeCreate: true,
          waitBeforeAgentStart: true,
        },
      ],
      defaultActionId: "dev",
    };
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        workspaces: { repo: repoConfig("repo", "/repos/repo") },
        workspaceOrder: ["repo"],
      }),
      existingPaths: new Set(["/repos/repo", "/repos/repo/.git"]),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    await Effect.runPromise(
      saveSettingsSnapshot(service, {
        workspaces: { repo: { expectedRepoPath: "/repos/repo", actions } },
      }),
    );
    expect((await Effect.runPromise(service.getRepoConfig("repo"))).actions).toEqual(actions);

    await Effect.runPromise(
      saveSettingsSnapshot(service, {
        workspaces: { repo: { expectedRepoPath: "/repos/repo", branchPrefix: "feature" } },
      }),
    );
    const repo = await Effect.runPromise(service.getRepoConfig("repo"));
    expect(repo.branchPrefix).toBe("feature");
    expect(repo.actions).toEqual(actions);
    expect(settingsConfig.writtenConfigs.at(-1)?.workspaces.repo?.actions).toEqual(actions);
  });
  test.each<{ reason: string; actions: RepoConfig["actions"]; message: string }>([
    {
      reason: "duplicate action ids",
      actions: {
        items: [
          {
            id: "dev",
            icon: "play",
            name: "Dev",
            command: "bun run dev",
            runOnWorktreeCreate: false,
            waitBeforeAgentStart: false,
          },
          {
            id: "dev",
            icon: "test",
            name: "Test",
            command: "bun test",
            runOnWorktreeCreate: false,
            waitBeforeAgentStart: false,
          },
        ],
        defaultActionId: "dev",
      },
      message: "Duplicate action id: dev",
    },
    {
      reason: "a default action outside the list",
      actions: {
        items: [
          {
            id: "dev",
            icon: "play",
            name: "Dev",
            command: "bun run dev",
            runOnWorktreeCreate: false,
            waitBeforeAgentStart: false,
          },
        ],
        defaultActionId: "missing",
      },
      message: "The default action must be one of the repository actions.",
    },
    {
      reason: "a wait on an action that does not run on worktree creation",
      actions: {
        items: [
          {
            id: "dev",
            icon: "play",
            name: "Dev",
            command: "bun run dev",
            runOnWorktreeCreate: false,
            waitBeforeAgentStart: true,
          },
        ],
        defaultActionId: "dev",
      },
      message: "can make the agent wait only when it runs on worktree creation.",
    },
  ])(
    "rejects repository actions with $reason without writing config",
    async ({ actions, message }) => {
      const settingsConfig = createFakeSettingsConfig({
        config: globalConfig({
          workspaces: { repo: repoConfig("repo", "/repos/repo") },
          workspaceOrder: ["repo"],
        }),
        existingPaths: new Set(["/repos/repo", "/repos/repo/.git"]),
      });
      const service = createWorkspaceSettingsService(settingsConfig);

      await expect(
        Effect.runPromise(
          saveSettingsSnapshot(service, {
            workspaces: { repo: { expectedRepoPath: "/repos/repo", actions } },
          }),
        ),
      ).rejects.toThrow(message);
      expect(settingsConfig.writtenConfigs).toEqual([]);
      expect((await Effect.runPromise(service.getRepoConfig("repo"))).actions).toEqual({
        items: [],
        defaultActionId: null,
      });
    },
  );
  test("loads repo config by canonical repository path", async () => {
    const service = createWorkspaceSettingsService(
      createFakeSettingsConfig({
        config: globalConfig({
          workspaces: {
            repo: repoConfig("repo", "/canonical/repo"),
          },
        }),
        canonicalPaths: {
          "/repo": "/canonical/repo",
        },
      }),
    );
    await expect(
      Effect.runPromise(service.getRepoConfigByRepoPath("/repo")),
    ).resolves.toMatchObject({
      workspaceId: "repo",
      repoPath: "/canonical/repo",
    });
    await expect(Effect.runPromise(service.getRepoConfigByRepoPath("/other"))).rejects.toThrow(
      "Workspace is not configured for repository: /other",
    );
  });
  test("reorders only open workspaces and rejects incomplete or duplicate orders", async () => {
    const service = createWorkspaceSettingsService(
      createFakeSettingsConfig({
        config: globalConfig({
          workspaces: {
            "repo-a": repoConfig("repo-a", "/repos/a"),
            "repo-b": repoConfig("repo-b", "/repos/b"),
          },
        }),
      }),
    );
    await expect(Effect.runPromise(service.reorderWorkspaces(["repo-a"]))).rejects.toThrow(
      "Workspace reorder must include exactly 2 open workspaces.",
    );
    await expect(
      Effect.runPromise(service.reorderWorkspaces(["repo-a", "repo-a"])),
    ).rejects.toThrow("Workspace reorder included duplicate workspace id: repo-a");
  });
  test("reorders open workspaces and preserves closed workspace slots", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        activeWorkspace: "repo-a",
        workspaceOrder: ["repo-a", "repo-b", "repo-c"],
        workspaces: {
          "repo-a": repoConfig("repo-a", "/repos/a"),
          "repo-b": { ...repoConfig("repo-b", "/repos/b"), closed: true },
          "repo-c": repoConfig("repo-c", "/repos/c"),
        },
      }),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    const records = await Effect.runPromise(service.reorderWorkspaces(["repo-c", "repo-a"]));

    expect(records.map((record) => record.workspaceId)).toEqual(["repo-c", "repo-a"]);
    expect(settingsConfig.writtenConfigs.at(-1)?.workspaceOrder).toEqual([
      "repo-c",
      "repo-b",
      "repo-a",
    ]);
    const catalog = await Effect.runPromise(service.getWorkspaceCatalog());
    expect(catalog.openWorkspaces.map((record) => record.workspaceId)).toEqual([
      "repo-c",
      "repo-a",
    ]);
    expect(catalog.closedWorkspaces.map((record) => record.workspaceId)).toEqual(["repo-b"]);
  });
  test("closes the active workspace and selects the first remaining open workspace", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        activeWorkspace: "repo-a",
        workspaceOrder: ["repo-a", "repo-b"],
        workspaces: {
          "repo-a": repoConfig("repo-a", "/repos/a"),
          "repo-b": repoConfig("repo-b", "/repos/b"),
        },
      }),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    const catalog = await Effect.runPromise(service.closeWorkspace("repo-a", "/repos/a"));

    expect(settingsConfig.writtenConfigs.at(-1)?.workspaces["repo-a"]?.closed).toBe(true);
    expect(settingsConfig.writtenConfigs.at(-1)?.activeWorkspace).toBe("repo-b");
    expect(catalog.openWorkspaces.map((record) => record.workspaceId)).toEqual(["repo-b"]);
    expect(catalog.closedWorkspaces.map((record) => record.workspaceId)).toEqual(["repo-a"]);
    expect(catalog.openWorkspaces[0]?.isActive).toBe(true);
    expect(await Effect.runPromise(service.listWorkspaces())).toHaveLength(1);
  });
  test("closing an inactive workspace keeps the active selection", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        activeWorkspace: "repo-b",
        workspaceOrder: ["repo-a", "repo-b"],
        workspaces: {
          "repo-a": repoConfig("repo-a", "/repos/a"),
          "repo-b": repoConfig("repo-b", "/repos/b"),
        },
      }),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    await Effect.runPromise(service.closeWorkspace("repo-a", "/repos/a"));

    expect(settingsConfig.writtenConfigs.at(-1)?.activeWorkspace).toBe("repo-b");
  });
  test("closing or removing the last open workspace clears the active workspace", async () => {
    const closeConfig = createFakeSettingsConfig({
      config: globalConfig({
        activeWorkspace: "repo-a",
        workspaceOrder: ["repo-a"],
        workspaces: { "repo-a": repoConfig("repo-a", "/repos/a") },
      }),
    });
    await Effect.runPromise(
      createWorkspaceSettingsService(closeConfig).closeWorkspace("repo-a", "/repos/a"),
    );
    expect(closeConfig.writtenConfigs.at(-1)?.activeWorkspace).toBeUndefined();

    const removeConfig = createFakeSettingsConfig({
      config: globalConfig({
        activeWorkspace: "repo-a",
        workspaceOrder: ["repo-a"],
        workspaces: { "repo-a": repoConfig("repo-a", "/repos/a") },
      }),
    });
    await Effect.runPromise(
      createWorkspaceSettingsService(removeConfig).removeWorkspaceRegistration(
        "repo-a",
        "/repos/a",
      ),
    );
    expect(removeConfig.writtenConfigs.at(-1)?.activeWorkspace).toBeUndefined();
    expect(removeConfig.writtenConfigs.at(-1)?.workspaces).toEqual({});
  });
  test("reopens a closed workspace, validates its repository, and selects it", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        activeWorkspace: "repo-b",
        workspaceOrder: ["repo-a", "repo-b"],
        workspaces: {
          "repo-a": { ...repoConfig("repo-a", "/repos/a"), closed: true },
          "repo-b": repoConfig("repo-b", "/repos/b"),
        },
      }),
      existingPaths: new Set(["/repos/a", "/repos/a/.git"]),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    const catalog = await Effect.runPromise(service.reopenWorkspace("repo-a", "/repos/a"));

    expect(settingsConfig.writtenConfigs.at(-1)?.workspaces["repo-a"]?.closed).toBe(false);
    expect(settingsConfig.writtenConfigs.at(-1)?.activeWorkspace).toBe("repo-a");
    expect(catalog.openWorkspaces.map((record) => record.workspaceId)).toEqual([
      "repo-a",
      "repo-b",
    ]);
    expect(catalog.closedWorkspaces).toEqual([]);
  });
  test("rejects reopening a closed workspace whose repository is unavailable", async () => {
    const service = createWorkspaceSettingsService(
      createFakeSettingsConfig({
        config: globalConfig({
          workspaces: {
            "repo-a": { ...repoConfig("repo-a", "/repos/a"), closed: true },
          },
        }),
      }),
    );

    await expect(Effect.runPromise(service.reopenWorkspace("repo-a", "/repos/a"))).rejects.toThrow(
      "Workspace path does not exist: /repos/a",
    );
  });
  test("rejects selecting a closed workspace", async () => {
    const service = createWorkspaceSettingsService(
      createFakeSettingsConfig({
        config: globalConfig({
          workspaces: {
            "repo-a": { ...repoConfig("repo-a", "/repos/a"), closed: true },
          },
        }),
      }),
    );

    await expect(Effect.runPromise(service.selectWorkspace("repo-a"))).rejects.toThrow(
      "Workspace is closed: repo-a. Reopen it before selecting it.",
    );
  });
  test("resolves repository paths to new, open, and closed matches", async () => {
    const service = createWorkspaceSettingsService(
      createFakeSettingsConfig({
        config: globalConfig({
          workspaceOrder: ["repo-a", "repo-b"],
          workspaces: {
            "repo-a": { ...repoConfig("repo-a", "/repos/a"), closed: true },
            "repo-b": repoConfig("repo-b", "/repos/b"),
          },
        }),
        canonicalPaths: {
          "/picked-open": "/repos/b",
          "/picked-closed": "/repos/a",
        },
      }),
    );

    expect(await Effect.runPromise(service.resolveWorkspacePath("/picked-new"))).toEqual({
      kind: "new",
    });
    expect(await Effect.runPromise(service.resolveWorkspacePath("/picked-open"))).toMatchObject({
      kind: "open",
      workspace: { workspaceId: "repo-b" },
    });
    expect(await Effect.runPromise(service.resolveWorkspacePath("/picked-closed"))).toMatchObject({
      kind: "closed",
      workspace: { workspaceId: "repo-a" },
    });
  });
  test("removes a workspace registration with its order and recent references", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        activeWorkspace: "repo-a",
        workspaceOrder: ["repo-a", "repo-b"],
        recentWorkspaces: ["repo-b", "repo-a"],
        workspaces: {
          "repo-a": repoConfig("repo-a", "/repos/a"),
          "repo-b": repoConfig("repo-b", "/repos/b"),
        },
      }),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    const catalog = await Effect.runPromise(
      service.removeWorkspaceRegistration("repo-a", "/repos/a"),
    );

    const written = settingsConfig.writtenConfigs.at(-1);
    expect(written?.workspaces).toEqual({ "repo-b": expect.any(Object) });
    expect(written?.workspaceOrder).toEqual(["repo-b"]);
    expect(written?.recentWorkspaces).toEqual(["repo-b"]);
    expect(written?.activeWorkspace).toBe("repo-b");
    expect(catalog.openWorkspaces.map((record) => record.workspaceId)).toEqual(["repo-b"]);
  });
  test("settings snapshots omit closed workspaces", async () => {
    const service = createWorkspaceSettingsService(
      createFakeSettingsConfig({
        config: globalConfig({
          workspaceOrder: ["repo-a", "repo-b"],
          workspaces: {
            "repo-a": repoConfig("repo-a", "/repos/a"),
            "repo-b": { ...repoConfig("repo-b", "/repos/b"), closed: true },
          },
        }),
      }),
    );

    const snapshot = await Effect.runPromise(service.getSettingsSnapshot());

    expect(Object.keys(snapshot.workspaces)).toEqual(["repo-a"]);
  });
  test("begins, records, and exposes an incomplete workspace removal", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        workspaceOrder: ["repo-a"],
        workspaces: { "repo-a": repoConfig("repo-a", "/repos/a") },
      }),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    const record = await Effect.runPromise(
      service.beginWorkspaceRemoval({
        workspaceId: "repo-a",
        expectedRepoPath: "/repos/a",
        removeTaskWorktrees: true,
      }),
    );

    expect(record.phase).toBe("worktrees");
    expect(record.removeTaskWorktrees).toBe(true);
    expect(settingsConfig.writtenConfigs.at(-1)?.workspaces["repo-a"]?.removal).toEqual(record);

    await Effect.runPromise(
      service.recordWorkspaceRemovalProgress({
        workspaceId: "repo-a",
        phase: "attachments",
        pendingWorktreePath: null,
      }),
    );

    const catalog = await Effect.runPromise(service.getWorkspaceCatalog());
    expect(catalog.openWorkspaces).toEqual([]);
    expect(catalog.closedWorkspaces).toEqual([]);
    expect(catalog.incompleteRemovals).toHaveLength(1);
    expect(catalog.incompleteRemovals[0]).toMatchObject({
      workspace: { workspaceId: "repo-a" },
      record: {
        phase: "attachments",
        removeTaskWorktrees: true,
        pendingWorktreePath: null,
      },
    });
    expect(await Effect.runPromise(service.listWorkspaces())).toEqual([]);
  });
  test("lets a retry keep task worktrees before worktree deletion starts", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        workspaceOrder: ["repo-a"],
        workspaces: {
          "repo-a": {
            ...repoConfig("repo-a", "/repos/a"),
            removal: {
              removeTaskWorktrees: true,
              phase: "worktrees",
              pendingWorktreePath: null,
            },
          },
        },
      }),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    const record = await Effect.runPromise(
      service.beginWorkspaceRemoval({
        workspaceId: "repo-a",
        expectedRepoPath: "/repos/a",
        removeTaskWorktrees: false,
      }),
    );

    expect(record).toEqual({
      removeTaskWorktrees: false,
      phase: "attachments",
      pendingWorktreePath: null,
    });
    expect(settingsConfig.writtenConfigs.at(-1)?.workspaces["repo-a"]?.removal).toEqual(record);
  });
  test("rejects close, reopen, and select while removal is incomplete", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        workspaceOrder: ["repo-a"],
        workspaces: {
          "repo-a": {
            ...repoConfig("repo-a", "/repos/a"),
            removal: {
              removeTaskWorktrees: false,
              phase: "attachments" as const,
              pendingWorktreePath: null,
            },
          },
        },
      }),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    await expect(Effect.runPromise(service.closeWorkspace("repo-a", "/repos/a"))).rejects.toThrow(
      "Workspace removal is incomplete",
    );
    await expect(Effect.runPromise(service.reopenWorkspace("repo-a", "/repos/a"))).rejects.toThrow(
      "Workspace removal is incomplete",
    );
    await expect(Effect.runPromise(service.selectWorkspace("repo-a"))).rejects.toThrow(
      "Workspace removal is incomplete",
    );
  });
  test("resolves a path with an incomplete removal as removing", async () => {
    const service = createWorkspaceSettingsService(
      createFakeSettingsConfig({
        config: globalConfig({
          workspaceOrder: ["repo-a"],
          workspaces: {
            "repo-a": {
              ...repoConfig("repo-a", "/repos/a"),
              removal: {
                removeTaskWorktrees: true,
                phase: "task_store" as const,
                pendingWorktreePath: null,
              },
            },
          },
        }),
      }),
    );

    expect(await Effect.runPromise(service.resolveWorkspacePath("/repos/a"))).toMatchObject({
      kind: "removing",
      removal: {
        workspace: { workspaceId: "repo-a" },
        record: {
          phase: "task_store",
          pendingWorktreePath: null,
        },
      },
    });
  });
  test("saves settings snapshots without changing theme and preserves workspace metadata", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        activeWorkspace: "repo",
        workspaceOrder: ["repo"],
        workspaces: {
          repo: repoConfig("repo", "/repos/repo"),
        },
      }),
      existingPaths: new Set(["/repos/repo", "/repos/repo/.git"]),
      canonicalPaths: {
        "/repos/repo": "/repos/repo",
      },
    });
    const service = createWorkspaceSettingsService(settingsConfig);
    const snapshot = await Effect.runPromise(service.getSettingsSnapshot());
    const repoSnapshot = snapshot.workspaces.repo;
    if (!repoSnapshot) {
      throw new Error("expected repo workspace snapshot");
    }
    const explicitChatSettings = {
      steerMessagesByDefault: true,
      showThinkingMessages: true,
      groupToolCalls: false,
      collapseFinishedToolCalls: true,
      expandFileDiffsByDefault: false,
      diffStyle: "unified" as const,
      diffIndicators: "none" as const,
      diffHeight: "scroll" as const,
      lineOverflow: "scroll" as const,
      hunkSeparators: "simple" as const,
      showConversationMinimap: false,
      autoResumeAfterUsageLimits: true,
    };
    const explicitAppearanceSettings = {
      horizontalScrollbarVisibility: "show" as const,
      sidebarSessionGrouping: "none" as const,
    };
    const records = await Effect.runPromise(
      saveSettingsSnapshot(service, {
        ...snapshot,
        appearance: explicitAppearanceSettings,
        chat: explicitChatSettings,
        agentRuntimes: {
          ...snapshot.agentRuntimes,
          codex: {
            enabled: true,
            executablePath: "/custom/codex",
            defaults: {
              sandboxMode: "danger-full-access",
              approvalPolicy: "never",
              approvalsReviewer: "auto_review",
              commandNetworkAccess: true,
            },
            roleOverrides: {
              spec: { sandboxMode: "read-only", approvalPolicy: "on-request" },
              planner: {
                sandboxMode: "read-only",
                approvalPolicy: "untrusted",
              },
              build: {
                sandboxMode: "workspace-write",
                approvalPolicy: "untrusted",
                commandNetworkAccess: true,
              },
              qa: {
                sandboxMode: "read-only",
                approvalPolicy: "on-request",
                approvalsReviewer: "user",
              },
            },
          },
        },
        workspaces: {
          repo: {
            ...repoSnapshot,
            repoPath: "/repos/repo",
          },
        },
      }),
    );
    expect(records).toHaveLength(1);
    expect(records[0]?.repoPath).toBe("/repos/repo");
    expect(settingsConfig.writtenConfigs[0]).toMatchObject({
      version: 4,
      system: {},
      activeWorkspace: "repo",
      theme: "light",
      workspaceOrder: ["repo"],
      workspaces: {
        repo: {
          repoPath: "/repos/repo",
        },
      },
    });
    expect(settingsConfig.writtenConfigs[0]?.agentRuntimes?.codex).toEqual({
      enabled: true,
      executablePath: "/custom/codex",
      defaults: {
        sandboxMode: "danger-full-access",
        approvalPolicy: "never",
        approvalsReviewer: "auto_review",
        commandNetworkAccess: true,
      },
      roleOverrides: {
        spec: { sandboxMode: "read-only", approvalPolicy: "on-request" },
        planner: { sandboxMode: "read-only", approvalPolicy: "untrusted" },
        build: {
          sandboxMode: "workspace-write",
          approvalPolicy: "untrusted",
          commandNetworkAccess: true,
        },
        qa: {
          sandboxMode: "read-only",
          approvalPolicy: "on-request",
          approvalsReviewer: "user",
        },
      },
    });
    expect(settingsConfig.writtenConfigs[0]?.chat).toEqual(explicitChatSettings);
    expect(settingsConfig.writtenConfigs[0]?.appearance).toEqual(explicitAppearanceSettings);
  });
  test("persists a workspace abbreviation and tile color through a settings snapshot save", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        activeWorkspace: "repo",
        workspaceOrder: ["repo"],
        workspaces: { repo: repoConfig("repo", "/repos/repo") },
      }),
      existingPaths: new Set(["/repos/repo", "/repos/repo/.git"]),
    });
    const service = createWorkspaceSettingsService(settingsConfig);
    const snapshot = await Effect.runPromise(service.getSettingsSnapshot());
    const repoSnapshot = snapshot.workspaces.repo;
    if (!repoSnapshot) {
      throw new Error("expected repo workspace snapshot");
    }

    const records = await Effect.runPromise(
      saveSettingsSnapshot(service, {
        ...snapshot,
        workspaces: {
          repo: { ...repoSnapshot, abbreviation: "iOS", tileColor: "#F08C00" },
        },
      }),
    );

    expect(records[0]).toMatchObject({ abbreviation: "iOS", tileColor: "#f08c00" });
    expect(settingsConfig.writtenConfigs[0]?.workspaces.repo).toMatchObject({
      abbreviation: "iOS",
      tileColor: "#f08c00",
    });
  });

  test("rejects a stored tile color that is not a 6-digit RGB hex value", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        activeWorkspace: "repo",
        workspaceOrder: ["repo"],
        workspaces: { repo: repoConfig("repo", "/repos/repo") },
      }),
      existingPaths: new Set(["/repos/repo", "/repos/repo/.git"]),
    });
    const service = createWorkspaceSettingsService(settingsConfig);
    const snapshot = await Effect.runPromise(service.getSettingsSnapshot());
    const repoSnapshot = snapshot.workspaces.repo;
    if (!repoSnapshot) {
      throw new Error("expected repo workspace snapshot");
    }

    const failure = await Effect.runPromise(
      Effect.result(
        saveSettingsSnapshot(service, {
          ...snapshot,
          workspaces: { repo: { ...repoSnapshot, tileColor: "blue" } },
        }),
      ),
    );

    expect(failure._tag).toBe("Failure");
    if (failure._tag === "Failure") {
      expect(String(failure.failure.message)).toContain(
        "Tile color must be a 6-digit RGB hex value, such as #3b82f6.",
      );
    }
    expect(settingsConfig.writtenConfigs).toHaveLength(0);
  });

  test("replaces only the selected workspace Agent Studio state", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        theme: "dark",
        workspaces: {
          repo: repoConfig("repo", "/repos/repo"),
          other: repoConfig("other", "/repos/other"),
        },
      }),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    const updatedRepo = await Effect.runPromise(
      service.replaceAgentStudioState("repo", {
        openTaskIds: ["task-2", "task-1"],
        activeTask: {
          taskId: "task-2",
          role: "build",
          externalSessionId: "session-2",
        },
      }),
    );

    expect(updatedRepo.agentStudioState).toEqual({
      openTaskIds: ["task-2", "task-1"],
      activeTask: {
        taskId: "task-2",
        role: "build",
        externalSessionId: "session-2",
      },
    });
    expect(settingsConfig.writtenConfigs[0]?.theme).toBe("dark");
    expect(settingsConfig.writtenConfigs[0]?.workspaces.other).toEqual(
      repoConfig("other", "/repos/other"),
    );
  });
  test("opens a started task after an earlier tab close finishes saving", async () => {
    let releaseClose!: () => void;
    let closeWriteStarted!: () => void;
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    const closeStarted = new Promise<void>((resolve) => {
      closeWriteStarted = resolve;
    });
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        workspaces: {
          repo: {
            ...repoConfig("repo", "/repos/repo"),
            agentStudioState: {
              openTaskIds: ["task-1", "task-2"],
              activeTask: { taskId: "task-1" },
            },
          },
        },
      }),
      beforeWrite: async (config) => {
        if (config.workspaces.repo?.agentStudioState.openTaskIds.length === 1) {
          closeWriteStarted();
          await closeGate;
        }
      },
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    const closing = Effect.runPromise(
      service.applyAgentStudioStateAction("repo", {
        type: "change_tabs",
        baseOpenTaskIds: ["task-1", "task-2"],
        openTaskIds: ["task-1"],
        activeTaskId: "task-1",
      }),
    );
    await closeStarted;
    const starting = Effect.runPromise(
      service.applyAgentStudioStateAction("repo", { type: "ensure_tab", taskId: "task-2" }),
    );
    releaseClose();
    await Promise.all([closing, starting]);

    expect(settingsConfig.writtenConfigs.at(-1)?.workspaces.repo?.agentStudioState).toEqual({
      openTaskIds: ["task-1", "task-2"],
      activeTask: { taskId: "task-1" },
    });
  });
  test("keeps a new task tab when a local tab change uses an older base", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({ workspaces: { repo: repoConfig("repo", "/repos/repo") } }),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    await Effect.runPromise(
      service.applyAgentStudioStateAction("repo", { type: "ensure_tab", taskId: "task-1" }),
    );
    await Effect.runPromise(
      service.applyAgentStudioStateAction("repo", { type: "ensure_tab", taskId: "task-3" }),
    );
    const updated = await Effect.runPromise(
      service.applyAgentStudioStateAction("repo", {
        type: "change_tabs",
        baseOpenTaskIds: ["task-1"],
        openTaskIds: ["task-1", "task-2"],
        activeTaskId: "task-2",
      }),
    );

    expect(updated.agentStudioState).toEqual({
      openTaskIds: ["task-1", "task-2", "task-3"],
      activeTask: { taskId: "task-2" },
    });
  });
  test("preserves the latest Agent Studio state during a stale settings snapshot save", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({
        workspaces: { repo: repoConfig("repo", "/repos/repo") },
      }),
      existingPaths: new Set(["/repos/repo", "/repos/repo/.git"]),
    });
    const service = createWorkspaceSettingsService(settingsConfig);
    const staleSnapshot = await Effect.runPromise(service.getSettingsSnapshot());

    await Effect.runPromise(
      service.replaceAgentStudioState("repo", {
        openTaskIds: ["task-1"],
        activeTask: { taskId: "task-1", role: "qa" },
      }),
    );
    await Effect.runPromise(
      saveSettingsSnapshot(service, {
        ...staleSnapshot,
        general: { openAgentStudioTabOnBackgroundSessionStart: false },
      }),
    );

    expect(settingsConfig.writtenConfigs.at(-1)?.workspaces.repo?.agentStudioState).toEqual({
      openTaskIds: ["task-1"],
      activeTask: { taskId: "task-1", role: "qa" },
    });
  });

  test("saves and reloads notification settings", async () => {
    const settingsConfig = createFakeSettingsConfig({ config: globalConfig() });
    const service = createWorkspaceSettingsService(settingsConfig);
    const snapshot = await Effect.runPromise(service.getSettingsSnapshot());
    const notifications = {
      ...snapshot.notifications,
      globalCue: "arrival" as const,
      volumePercent: 65,
      osFocus: "always_send" as const,
      kinds: {
        ...snapshot.notifications.kinds,
        "agent.session_idle": {
          enabled: true,
          target: "os" as const,
          sound: "pulse" as const,
        },
      },
    };

    await Effect.runPromise(saveSettingsSnapshot(service, { ...snapshot, notifications }));

    const reloaded = await Effect.runPromise(service.getSettingsSnapshot());
    expect(reloaded.notifications).toEqual(notifications);
  });

  test("preserves notifications during unrelated settings writes", async () => {
    const notifications = {
      ...createSpecPlanBuildNotificationSettings(),
      volumePercent: 70,
    };
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({ notifications }),
    });
    const service = createWorkspaceSettingsService(settingsConfig);

    await Effect.runPromise(service.setTheme("dark"));

    expect((await Effect.runPromise(service.getSettingsSnapshot())).notifications).toEqual(
      notifications,
    );
  });
  test("persists the system theme preference and keeps an explicit stored choice", async () => {
    const settingsConfig = createFakeSettingsConfig({ config: globalConfig({ theme: "dark" }) });
    const service = createWorkspaceSettingsService(settingsConfig);

    expect((await Effect.runPromise(service.getSettingsSnapshot())).theme).toBe("dark");

    await Effect.runPromise(service.setTheme("system"));

    expect((await Effect.runPromise(service.getSettingsSnapshot())).theme).toBe("system");
  });
  test("rejects an unknown theme preference with a validation error", async () => {
    const service = createWorkspaceSettingsService(
      createFakeSettingsConfig({ config: globalConfig() }),
    );

    // SAFETY: the test drives the runtime validation path with a value the type rejects.
    await expect(
      // biome-ignore lint/suspicious/noExplicitAny: the test supplies an invalid runtime value.
      Effect.runPromise(service.setTheme("sepia" as any)),
    ).rejects.toThrow();
  });
  test("does not let a failed theme write escape through a concurrent settings save", async () => {
    let rejectThemeWrite: ((reason: Error) => void) | undefined;
    let markThemeWriteStarted: (() => void) | undefined;
    const themeWriteStarted = new Promise<void>((resolve) => {
      markThemeWriteStarted = resolve;
    });
    const themeWriteResult = new Promise<void>((_resolve, reject) => {
      rejectThemeWrite = reject;
    });
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig(),
      beforeWrite: async (nextConfig) => {
        if (
          nextConfig.theme === "dark" &&
          nextConfig.general.openAgentStudioTabOnBackgroundSessionStart
        ) {
          markThemeWriteStarted?.();
          await themeWriteResult;
        }
      },
    });
    const service = createWorkspaceSettingsService(settingsConfig);
    const snapshot = await Effect.runPromise(service.getSettingsSnapshot());

    const themeWrite = Effect.runPromise(service.setTheme("dark"));
    await themeWriteStarted;
    const settingsWrite = Effect.runPromise(
      saveSettingsSnapshot(service, {
        ...snapshot,
        general: { openAgentStudioTabOnBackgroundSessionStart: false },
      }),
    );
    rejectThemeWrite?.(new Error("theme write failed"));

    await expect(themeWrite).rejects.toThrow("theme write failed");
    await settingsWrite;
    const persisted = await Effect.runPromise(service.getSettingsSnapshot());
    expect(persisted.theme).toBe("light");
    expect(persisted.general.openAgentStudioTabOnBackgroundSessionStart).toBe(false);
  });
  test("preserves a queued favorite update when a full settings save starts first", async () => {
    let markSettingsWriteStarted: (() => void) | undefined;
    let releaseSettingsWrite: (() => void) | undefined;
    const settingsWriteStarted = new Promise<void>((resolve) => {
      markSettingsWriteStarted = resolve;
    });
    const settingsWriteGate = new Promise<void>((resolve) => {
      releaseSettingsWrite = resolve;
    });
    const oldFavorite = {
      runtimeKind: "opencode" as const,
      providerId: "openai",
      modelId: "gpt-4",
    };
    const newFavorite = {
      runtimeKind: "codex" as const,
      providerId: "openai",
      modelId: "gpt-5",
    };
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({ agentModelFavorites: [oldFavorite] }),
      beforeWrite: async (nextConfig) => {
        if (!nextConfig.general.openAgentStudioTabOnBackgroundSessionStart) {
          markSettingsWriteStarted?.();
          await settingsWriteGate;
        }
      },
    });
    const service = createWorkspaceSettingsService(settingsConfig);
    const staleSnapshot = await Effect.runPromise(service.getSettingsSnapshot());

    const settingsWrite = Effect.runPromise(
      saveSettingsSnapshot(service, {
        ...staleSnapshot,
        general: { openAgentStudioTabOnBackgroundSessionStart: false },
      }),
    );
    await settingsWriteStarted;
    const favoriteWrite = Effect.runPromise(service.updateAgentModelFavorites([newFavorite]));
    releaseSettingsWrite?.();

    await Promise.all([settingsWrite, favoriteWrite]);
    const persisted = await Effect.runPromise(service.getSettingsSnapshot());
    expect(persisted.general.openAgentStudioTabOnBackgroundSessionStart).toBe(false);
    expect(persisted.agentModelFavorites).toEqual([newFavorite]);
  });
  test("keeps a concurrent favorite update when saving edited settings fields", async () => {
    let markFavoriteWriteStarted: (() => void) | undefined;
    let releaseFavoriteWrite: (() => void) | undefined;
    const favoriteWriteStarted = new Promise<void>((resolve) => {
      markFavoriteWriteStarted = resolve;
    });
    const favoriteWriteGate = new Promise<void>((resolve) => {
      releaseFavoriteWrite = resolve;
    });
    const oldFavorite = {
      runtimeKind: "opencode" as const,
      providerId: "openai",
      modelId: "gpt-4",
    };
    const newFavorite = {
      runtimeKind: "codex" as const,
      providerId: "openai",
      modelId: "gpt-5",
    };
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig({ agentModelFavorites: [oldFavorite] }),
      beforeWrite: async (nextConfig) => {
        if (nextConfig.agentModelFavorites[0]?.modelId === newFavorite.modelId) {
          markFavoriteWriteStarted?.();
          await favoriteWriteGate;
        }
      },
    });
    const service = createWorkspaceSettingsService(settingsConfig);
    const staleSnapshot = await Effect.runPromise(service.getSettingsSnapshot());

    const favoriteWrite = Effect.runPromise(service.updateAgentModelFavorites([newFavorite]));
    await favoriteWriteStarted;
    const settingsWrite = Effect.runPromise(
      saveSettingsSnapshot(service, {
        ...staleSnapshot,
        general: { openAgentStudioTabOnBackgroundSessionStart: false },
      }),
    );
    releaseFavoriteWrite?.();

    await favoriteWrite;
    await settingsWrite;
    const persisted = await Effect.runPromise(service.getSettingsSnapshot());
    expect(persisted.general.openAgentStudioTabOnBackgroundSessionStart).toBe(false);
    expect(persisted.agentModelFavorites).toEqual([newFavorite]);
  });
  test("rejects invalid Codex snapshot settings without writing config", async () => {
    const settingsConfig = createFakeSettingsConfig({
      config: globalConfig(),
    });
    const service = createWorkspaceSettingsService(
      withTaskWorkflowSettings(settingsConfig, testWorkflowSettings()),
    );
    const snapshot = await Effect.runPromise(service.getSettingsSnapshot());

    await expect(
      Effect.runPromise(
        saveSettingsSnapshot(service, {
          ...snapshot,
          agentRuntimes: {
            ...snapshot.agentRuntimes,
            codex: {
              enabled: true,
              executablePath: "/bin/codex",
              defaults: { ...DEFAULT_CODEX_RUNTIME_POLICY },
              roleOverrides: { build: { sandboxMode: "read-only" } },
            },
          },
        }),
      ),
    ).rejects.toThrow("Codex build role sandboxMode cannot be read-only");
    expect(settingsConfig.writtenConfigs).toHaveLength(0);
  });
  test("rejects edits for an unknown workspace", async () => {
    const service = createWorkspaceSettingsService(
      createFakeSettingsConfig({
        config: globalConfig(),
      }),
    );
    await expect(
      Effect.runPromise(
        saveSettingsSnapshot(service, {
          workspaces: { repo: { expectedRepoPath: "/repos/repo", branchPrefix: "new" } },
        }),
      ),
    ).rejects.toThrow("Workspace repo is no longer open");
  });
  test("does not repeat repository readiness checks for an unrelated settings edit", async () => {
    const config = createFakeSettingsConfig({
      config: globalConfig({ workspaces: { repo: repoConfig("repo", "/repos/repo") } }),
    });
    const service = createWorkspaceSettingsService(config);
    await Effect.runPromise(
      saveSettingsSnapshot(service, { global: { chat: { showThinkingMessages: true } } }),
    );
    expect((await Effect.runPromise(service.getSettingsSnapshot())).chat.showThinkingMessages).toBe(
      true,
    );
  });
  test("rejects a stale save when a non-default runtime profile changes between prepare and commit", async () => {
    const config = createFakeSettingsConfig({ config: globalConfig() });
    const runtimeProfileService = createTestRuntimeProfileService({
      profiles: [
        ...defaultRuntimeProfilesFromAgentRuntimes(globalConfig().agentRuntimes),
        {
          id: "codex-work",
          runtimeKind: "codex",
          name: "Codex Work",
          enabled: true,
          executablePath: "/bin/codex-v1",
          loginFolder: "/tmp/codex-work",
          arguments: [],
          environment: [],
        },
      ],
    });
    const service = createEffectWorkspaceSettingsService(
      config,
      testWorkflowSettings(builtinTaskWorkflows),
      runtimeProfileService,
    );

    const firstDraft = await Effect.runPromise(
      service.prepareSettingsSnapshot({
        global: {
          runtimeProfiles: {
            update: [{ id: "codex-work", executablePath: "/bin/codex-v2" }],
          },
        },
      }),
    );
    const secondDraft = await Effect.runPromise(
      service.prepareSettingsSnapshot({
        global: {
          runtimeProfiles: {
            update: [{ id: "codex-work", executablePath: "/bin/codex-v3" }],
          },
        },
      }),
    );

    await Effect.runPromise(service.saveSettingsSnapshotWith(firstDraft, (write) => write));

    const conflict = await Effect.runPromise(
      Effect.flip(service.saveSettingsSnapshotWith(secondDraft, (write) => write)),
    );
    expect(conflict._tag).toBe("HostValidationError");
    expect(conflict.message).toContain("Runtime profiles changed during review");

    const persisted = await Effect.runPromise(runtimeProfileService.getProfile("codex-work"));
    expect(persisted?.executablePath).toBe("/bin/codex-v2");
  });
});
