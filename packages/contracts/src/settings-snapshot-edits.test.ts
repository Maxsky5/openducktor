import { describe, expect, test } from "bun:test";
import {
  globalConfigSchema,
  globalSettingsPatchSchema,
  settingsSnapshotSchema,
  workspaceSettingsPatchSchema,
} from "./config-schemas";
import { promptOverrideKey, ROLE_INSTRUCTIONS_PROMPT_ID } from "./prompt-schemas";
import { systemOpenInToolIdSchema } from "./system-open-schemas";
import {
  applyCustomAgentRoleEdits,
  applyGlobalSettingsPatch,
  applySettingsSnapshotPatch,
  diffSettingsSnapshot,
} from "./settings-snapshot-edits";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

describe("settings snapshot edits", () => {
  test("saves the Snooze ended setting into a config from before it", () => {
    const current = globalConfigSchema.parse({ version: 4 });
    const { snoozeEnded: _missing, ...older } = current.notifications;
    const before = settingsSnapshotSchema.parse({ theme: "light", notifications: older });
    const after = structuredClone(before);
    after.notifications.snoozeEnded = { enabled: false, target: "os", sound: "none" };

    const edits = diffSettingsSnapshot(before, after);

    expect(edits.global?.notifications).toEqual({
      snoozeEnded: { type: "set", value: { enabled: false, target: "os", sound: "none" } },
    });
    expect(
      applyGlobalSettingsPatch(
        { ...current, notifications: older },
        globalSettingsPatchSchema.parse(edits.global),
        "request",
      ).notifications.snoozeEnded,
    ).toEqual({ enabled: false, target: "os", sound: "none" });
  });

  test("saves the session archive rules into a config from before them", () => {
    const current = globalConfigSchema.parse({ version: 4 });
    const {
      sessionAutoArchived: _archived,
      sessionAutoArchiveBlocked: _blocked,
      ...older
    } = current.notifications;
    const before = settingsSnapshotSchema.parse({ theme: "light", notifications: older });
    const after = structuredClone(before);
    after.notifications.sessionAutoArchived = { enabled: false, target: "os", sound: "none" };

    const edits = diffSettingsSnapshot(before, after);

    expect(
      applyGlobalSettingsPatch(
        { ...current, notifications: older },
        globalSettingsPatchSchema.parse(edits.global),
        "request",
      ).notifications.sessionAutoArchived,
    ).toEqual({ enabled: false, target: "os", sound: "none" });
  });

  test("a clear sends an empty exclusion list but leaves no empty field in the acknowledged profile", () => {
    const before = settingsSnapshotSchema.parse({
      theme: "light",
      workspaces: {},
      runtimeProfiles: [
        {
          id: "claude",
          runtimeKind: "claude",
          name: "Claude",
          enabled: true,
          executablePath: "",
          loginFolder: null,
          arguments: [],
          environment: [],
          disabledModels: [{ providerId: "claude", modelIds: ["opus"] }],
        },
      ],
    });
    const after = structuredClone(before);
    after.runtimeProfiles![0]!.disabledModels = undefined;
    const edits = diffSettingsSnapshot(before, after);
    expect(edits.global?.runtimeProfiles?.update).toEqual([{ id: "claude", disabledModels: [] }]);
    const saved = applySettingsSnapshotPatch(before, edits, { preferences: true });
    expect(saved.runtimeProfiles![0]!.disabledModels).toBeUndefined();
    expect(diffSettingsSnapshot(saved, after).global?.runtimeProfiles).toBeUndefined();
    expect(
      applySettingsSnapshotPatch(
        before,
        { global: { runtimeProfiles: { update: [{ id: "claude", name: "Team" }] } } },
        { preferences: true },
      ).runtimeProfiles![0]!.disabledModels,
    ).toEqual(before.runtimeProfiles![0]!.disabledModels);
  });

  test("round-trips a change of every editable field through diff and apply", () => {
    const before = settingsSnapshotSchema.parse({
      theme: "light",
      runtimeProfiles: [
        {
          id: "opencode",
          runtimeKind: "opencode",
          name: "OpenCode",
          enabled: false,
          executablePath: "",
          loginFolder: null,
          arguments: [],
          environment: [],
        },
      ],
      workspaces: {
        repo: {
          workspaceId: "repo",
          workspaceName: "Repo",
          checkouts: [
            {
              runnerId: RUNNER_ID,
              checkout: { repoPath: "/repo", worktreeBasePath: "/worktrees" },
            },
          ],
          defaultTargetBranch: { remote: "origin", branch: "main" },
          abbreviation: "RE",
        },
      },
    });
    const after = structuredClone(before);
    after.system = { preferredOpenInToolId: systemOpenInToolIdSchema.options[0] };
    after.git.defaultMergeMethod = "squash";
    after.general.openAgentStudioTabOnBackgroundSessionStart = false;
    after.appearance.horizontalScrollbarVisibility = "hide";
    after.chat.showThinkingMessages = true;
    after.reusablePrompts = [{ id: "review", name: "Review", description: "", content: "Check" }];
    after.kanban.doneVisibleDays = 3;
    after.notifications.volumePercent = 50;
    after.agentRuntimes.opencode.executablePath = "/bin/opencode";
    after.runtimeProfiles = [
      {
        id: "opencode",
        runtimeKind: "opencode",
        name: "OpenCode Work",
        disabledModels: [{ providerId: "acme", modelIds: ["nx"] }],
        enabled: true,
        executablePath: "/bin/opencode",
        loginFolder: null,
        arguments: ["--print-logs"],
        environment: [{ name: "API_HOST", secret: false, value: "https://example.test" }],
      },
    ];
    after.globalPromptOverrides = {
      [promptOverrideKey({
        ownerKind: "workflow",
        ownerId: "rpi",
        promptId: "messages.spec_start",
      })]: { template: "Spec", baseVersion: 1, enabled: true },
    };
    after.globalPromptAppends = {
      [promptOverrideKey({
        ownerKind: "workflow",
        ownerId: "rpi",
        promptId: "workflow.rules",
      })]: { text: "Also check docs.", enabled: true },
    };
    after.customAgentRoles = [{ id: "reviewer", name: "Reviewer", systemPrompt: "Review" }];
    after.autopilot = {
      alwaysStartQaReviewsFresh: true,
      rules: [
        {
          workflowId: "openducktor-spec-plan-build",
          eventId: "taskRejectedByQa",
          actionIds: ["build"],
        },
      ],
    };
    const model = {
      runtimeKind: "opencode" as const,
      runtimeProfileId: "opencode-work",
      providerId: "openai",
      modelId: "gpt-5",
    };
    after.workspaces.repo = {
      workspaceId: "repo",
      workspaceName: "Renamed",
      environment: { PORT: "" },
      checkouts: [{ runnerId: RUNNER_ID, checkout: { repoPath: "/moved" } }],
      tileColor: "#f08c00",
      defaultModel: model,
      namingModel: { ...model, variant: "low" },
      branchPrefix: "feature",
      defaultTargetBranch: { remote: "upstream", branch: "develop" },
      git: { provider: { id: "github", enabled: true, autoDetected: false } },
      hooks: { beforeWorktreeRemoval: ["bun test"] },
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
        defaultActionId: "dev",
      },
      worktreeCopyPaths: [".env"],
      sharedSettingOverrides: ['["branchPrefix"]'],
      promptOverrides: {
        [promptOverrideKey({
          ownerKind: "role",
          ownerId: "qa",
          promptId: ROLE_INSTRUCTIONS_PROMPT_ID,
        })]: { template: "QA", baseVersion: 2, enabled: false },
      },
      promptAppends: {
        [promptOverrideKey({
          ownerKind: "role",
          ownerId: "build",
          promptId: ROLE_INSTRUCTIONS_PROMPT_ID,
        })]: { text: "Run the linter.", enabled: false },
      },
      agentDefaults: { build: model },
    };

    const edits = diffSettingsSnapshot(before, after);

    // A patch field without an edit rule is missing here, so this check fails for it.
    expect(Object.keys(edits.global ?? {}).toSorted()).toEqual(
      Object.keys(globalSettingsPatchSchema.shape).toSorted(),
    );
    // A diff sends the default action in `actions`. Only the checkout settings send it alone.
    expect(["defaultActionId", ...Object.keys(edits.workspaces?.repo ?? {})].toSorted()).toEqual(
      Object.keys(workspaceSettingsPatchSchema.shape).toSorted(),
    );
    expect(edits.workspaces?.repo).toMatchObject({
      abbreviation: { type: "clear" },
      checkout: {
        runnerId: RUNNER_ID,
        expectedRepoPath: "/repo",
        repoPath: "/moved",
        worktreeBasePath: { type: "clear" },
      },
    });
    expect(applySettingsSnapshotPatch(before, edits, { preferences: true })).toEqual(
      settingsSnapshotSchema.parse(after),
    );
  });

  test("a default action patch keeps the actions of the server", () => {
    const actions = {
      items: [
        {
          id: "dev",
          icon: "play" as const,
          name: "Dev",
          command: "bun run dev",
          runOnWorktreeCreate: false,
          waitBeforeAgentStart: false,
        },
      ],
      defaultActionId: "dev",
    };
    const before = settingsSnapshotSchema.parse({
      theme: "light",
      workspaces: {
        repo: {
          workspaceId: "repo",
          workspaceName: "Repo",
          checkouts: [],
          defaultTargetBranch: { remote: "origin", branch: "main" },
          actions,
        },
      },
    });
    const patch = { workspaces: { repo: { defaultActionId: "only-on-a-runner" } } };
    expect(
      applySettingsSnapshotPatch(before, patch, { preferences: true }).workspaces.repo?.actions,
    ).toEqual({ ...actions, defaultActionId: "only-on-a-runner" });
  });

  test("merges optional object leaves into newer settings and replaces arrays and records", () => {
    const before = settingsSnapshotSchema.parse({
      theme: "light",
      agentRuntimes: {
        claude: {
          enabled: true,
          executablePath: "claude",
          defaults: {
            toolAvailability: { Read: true, Edit: false },
            permissions: { allow: ["Read"], deny: ["Bash"] },
            sandbox: { filesystem: { allowWrite: ["/old"], denyRead: ["/secret"] } },
          },
        },
      },
      workspaces: {
        repo: {
          workspaceId: "repo",
          workspaceName: "Repo",
          checkouts: [{ runnerId: RUNNER_ID, checkout: { repoPath: "/repo" } }],
          defaultTargetBranch: { remote: "origin", branch: "main" },
          defaultModel: {
            runtimeKind: "claude",
            providerId: "anthropic",
            modelId: "old",
            variant: "fast",
          },
        },
      },
    });
    const after = structuredClone(before);
    after.agentRuntimes.claude.defaults.toolAvailability = { Read: false };
    after.agentRuntimes.claude.defaults.permissions!.allow = [];
    after.agentRuntimes.claude.defaults.sandbox!.filesystem!.allowWrite = ["/new"];
    after.agentRuntimes.claude.defaults.sandbox!.network = {};
    delete after.workspaces.repo!.defaultModel!.variant;
    const edits = diffSettingsSnapshot(before, after);
    expect(edits.global?.agentRuntimes?.claude?.defaults).toEqual({
      toolAvailability: { type: "set", value: { Read: false } },
      permissions: { type: "set", value: { allow: { type: "set", value: [] } } },
      sandbox: {
        type: "set",
        value: {
          filesystem: { type: "set", value: { allowWrite: { type: "set", value: ["/new"] } } },
          network: { type: "set", value: {} },
        },
      },
    });
    const current = structuredClone(before);
    current.agentRuntimes.claude.defaults.permissions!.deny = ["Edit"];
    current.agentRuntimes.claude.defaults.sandbox!.filesystem!.denyRead = ["/private"];
    current.workspaces.repo!.defaultModel!.modelId = "newer";
    const unchanged = structuredClone(current);
    const saved = applySettingsSnapshotPatch(current, edits, { preferences: true });
    expect(saved.agentRuntimes.claude.defaults).toEqual({
      toolAvailability: { Read: false },
      permissions: { allow: [], deny: ["Edit"] },
      sandbox: { filesystem: { allowWrite: ["/new"], denyRead: ["/private"] }, network: {} },
    });
    expect(saved.workspaces.repo!.defaultModel).toEqual({
      runtimeKind: "claude",
      providerId: "anthropic",
      modelId: "newer",
    });
    expect(current).toEqual(unchanged);
  });

  test("acknowledges keyed races while requests reject them and both reject overlapping edits", () => {
    const role = { id: "existing", name: "Existing", systemPrompt: "Current" };
    const edits = {
      create: [
        { ...role, systemPrompt: "Submitted" },
        { ...role, id: "new", name: "New" },
      ],
      update: { removed: { name: "Renamed" } },
      remove: ["gone"],
    };
    expect(() => applyCustomAgentRoleEdits([role], edits, "request")).toThrow("already exists");
    expect(() => applyCustomAgentRoleEdits([role], { update: edits.update }, "request")).toThrow(
      "no longer exists",
    );
    expect(applyCustomAgentRoleEdits([role], edits, "acknowledged")).toEqual([
      role,
      { ...role, id: "new", name: "New" },
    ]);
    for (const application of ["request", "acknowledged"] as const) {
      expect(() =>
        applyCustomAgentRoleEdits(
          [role],
          {
            update: { existing: { name: "Renamed" } },
            remove: ["existing"],
          },
          application,
        ),
      ).toThrow("more than one edit");
      expect(() => applyCustomAgentRoleEdits([], { create: [role, role] }, application)).toThrow(
        "IDs must be unique",
      );
    }
  });

  test.each(["extra", "constructor"])(
    "edits configured runtime %s without changing runtime definitions",
    (runtimeKind) => {
      const before = settingsSnapshotSchema.parse({
        theme: "light",
        agentRuntimes: {
          [runtimeKind]: { enabled: false, executablePath: "old" },
          removed: { enabled: false, executablePath: "removed" },
        },
      });
      const after = structuredClone(before);
      after.agentRuntimes[runtimeKind] = { enabled: true, executablePath: "new" };
      after.agentRuntimes.added = { enabled: true, executablePath: "added" };
      delete after.agentRuntimes.removed;
      const edits = diffSettingsSnapshot(before, after);
      expect(edits).toEqual({
        global: {
          agentRuntimes: { [runtimeKind]: { enabled: true, executablePath: "new" } },
        },
      });
      expect(
        applySettingsSnapshotPatch(before, edits, { preferences: true }).agentRuntimes[runtimeKind],
      ).toEqual({ enabled: true, executablePath: "new" });
    },
  );

  test("rejects edits for missing runtimes in requests and acknowledgments", () => {
    const missing = globalConfigSchema.parse({ version: 4 });
    for (const application of ["request", "acknowledged"] as const)
      expect(() =>
        applyGlobalSettingsPatch(
          missing,
          { agentRuntimes: { extra: { enabled: true } } },
          application,
        ),
      ).toThrow("Runtime extra is no longer configured");
  });

  test("diffs and applies optional speed on workspace default and role defaults", () => {
    const before = settingsSnapshotSchema.parse({
      theme: "light",
      workspaces: {
        repo: {
          workspaceId: "repo",
          workspaceName: "Repo",
          checkouts: [{ runnerId: RUNNER_ID, checkout: { repoPath: "/repo" } }],
          defaultTargetBranch: { remote: "origin", branch: "main" },
          defaultModel: {
            runtimeKind: "codex",
            providerId: "openai",
            modelId: "gpt-5",
            speed: "priority",
          },
          agentDefaults: {
            build: {
              runtimeKind: "claude",
              providerId: "anthropic",
              modelId: "claude-opus-4",
            },
          },
        },
      },
    });
    const after = structuredClone(before);
    delete after.workspaces.repo!.defaultModel!.speed;
    after.workspaces.repo!.agentDefaults.build!.speed = "fast";

    const edits = diffSettingsSnapshot(before, after);
    expect(edits.workspaces?.repo?.defaultModel).toEqual({
      type: "set",
      value: { speed: { type: "clear" } },
    });
    expect(edits.workspaces?.repo?.agentDefaults).toEqual({
      update: { build: { speed: { type: "set", value: "fast" } } },
    });
    expect(applySettingsSnapshotPatch(before, edits, { preferences: true })).toEqual(after);
  });

  test("applies model default runtimeProfileId patch rules", () => {
    const before = settingsSnapshotSchema.parse({
      theme: "light",
      workspaces: {
        repo: {
          workspaceId: "repo",
          workspaceName: "Repo",
          checkouts: [{ runnerId: RUNNER_ID, checkout: { repoPath: "/repo" } }],
          defaultTargetBranch: { remote: "origin", branch: "main" },
          defaultModel: {
            runtimeKind: "codex",
            runtimeProfileId: "codex-work",
            providerId: "openai",
            modelId: "gpt-5",
          },
        },
      },
    });

    // Changing runtimeKind without runtimeProfileId resets to default profile of new kind.
    const kindChange = applySettingsSnapshotPatch(
      before,
      {
        workspaces: {
          repo: {
            defaultModel: {
              type: "set",
              value: { runtimeKind: "claude", providerId: "anthropic", modelId: "claude-opus-4" },
            },
          },
        },
      },
      { preferences: true },
    );
    expect(kindChange.workspaces.repo?.defaultModel?.runtimeProfileId).toBe("claude");

    // Changing only modelId keeps the saved runtimeProfileId.
    const modelChange = applySettingsSnapshotPatch(
      before,
      {
        workspaces: {
          repo: {
            defaultModel: {
              type: "set",
              value: { modelId: "gpt-5.2" },
            },
          },
        },
      },
      { preferences: true },
    );
    expect(modelChange.workspaces.repo?.defaultModel?.runtimeProfileId).toBe("codex-work");
  });

  test("injects pending runtime profile secrets and keeps acknowledged creates in sync", () => {
    const before = settingsSnapshotSchema.parse({
      theme: "light",
      runtimeProfiles: [
        {
          id: "claude",
          runtimeKind: "claude",
          name: "Claude",
          enabled: true,
          executablePath: "/bin/claude",
          loginFolder: null,
          arguments: [],
          environment: [
            { name: "EXISTING_KEY", secret: true },
            { name: "ROTATED_KEY", secret: true },
            { name: "PLAIN_VAR", secret: false, value: "one" },
          ],
        },
      ],
    });
    const after = structuredClone(before);
    after.runtimeProfiles = [
      ...before.runtimeProfiles!,
      {
        id: "draft-codex-1",
        runtimeKind: "codex",
        name: "Work Codex",
        enabled: true,
        executablePath: "/bin/codex",
        loginFolder: null,
        arguments: [],
        environment: [{ name: "API_TOKEN", secret: true }],
      },
    ];

    const saveInput = diffSettingsSnapshot(before, after, {
      pendingSecrets: {
        claude: { ROTATED_KEY: "rotated-secret-123" },
        "draft-codex-1": { API_TOKEN: "new-codex-secret" },
      },
    });
    expect(saveInput.global?.runtimeProfiles).toEqual({
      create: [
        {
          runtimeKind: "codex",
          name: "Work Codex",
          enabled: true,
          executablePath: "/bin/codex",
          loginFolder: null,
          arguments: [],
          environment: [{ name: "API_TOKEN", secret: true, value: "new-codex-secret" }],
        },
      ],
      update: [
        {
          id: "claude",
          environment: [
            { name: "EXISTING_KEY", secret: true, keep: true },
            { name: "ROTATED_KEY", secret: true, value: "rotated-secret-123" },
            { name: "PLAIN_VAR", secret: false, value: "one" },
          ],
        },
      ],
    });
    expect(JSON.stringify(after)).not.toContain("rotated-secret-123");
    expect(JSON.stringify(after)).not.toContain("new-codex-secret");

    const acknowledgedBaseline = applySettingsSnapshotPatch(before, saveInput, {
      preferences: false,
    });
    const acknowledgedDraft = applySettingsSnapshotPatch(before, saveInput, { preferences: true });
    expect(
      diffSettingsSnapshot(acknowledgedBaseline, acknowledgedDraft).global?.runtimeProfiles,
    ).toBeUndefined();
  });

  test("acknowledges newly created runtime profiles with a 64-character name without exceeding ID length", () => {
    const before = settingsSnapshotSchema.parse({
      theme: "light",
      runtimeProfiles: [
        {
          id: "codex",
          runtimeKind: "codex",
          name: "Codex",
          enabled: true,
          executablePath: "/bin/codex",
          loginFolder: null,
          arguments: [],
          environment: [],
        },
      ],
    });
    const maxLengthName = "a".repeat(64);
    const after = structuredClone(before);
    after.runtimeProfiles = [
      ...before.runtimeProfiles!,
      {
        id: "draft-codex-1",
        runtimeKind: "codex",
        name: maxLengthName,
        enabled: true,
        executablePath: "/bin/codex",
        loginFolder: null,
        arguments: [],
        environment: [],
      },
    ];

    const saveInput = diffSettingsSnapshot(before, after);
    const acknowledged = applySettingsSnapshotPatch(before, saveInput, { preferences: true });
    const created = acknowledged.runtimeProfiles?.find((profile) => profile.name === maxLengthName);
    expect(created).toBeDefined();
    expect(created?.id.length).toBeLessThanOrEqual(64);
  });
});
