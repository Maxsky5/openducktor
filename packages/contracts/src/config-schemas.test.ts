import { diffSettingsSnapshot } from "./settings-snapshot-edits";
import { describe, expect, test } from "bun:test";
import type { JSONType } from "zod";
import { workspaceRecordSchema } from "./git-schemas";
import { createDefaultNotificationSettings } from "./notification-schemas";
import {
  APP_PLATFORM_VALUES,
  agentModelFavoriteKey,
  agentModelFavoritesSchema,
  autopilotSettingsSchema,
  appearanceSettingsSchema,
  appPlatformSchema,
  CHAT_DIFF_HEIGHT_VALUES,
  CHAT_DIFF_INDICATOR_VALUES,
  CHAT_DIFF_STYLE_VALUES,
  CHAT_HUNK_SEPARATOR_VALUES,
  CHAT_LINE_OVERFLOW_VALUES,
  chatSettingsSchema,
  codexRuntimeConfigSchema,
  configuredEnabledRuntimeKinds,
  createDefaultAutopilotSettings,
  DEFAULT_AGENT_RUNTIMES,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_CHAT_SETTINGS,
  DEFAULT_CODEX_RUNTIME_POLICY,
  DEFAULT_KANBAN_SETTINGS,
  globalConfigSchema,
  HORIZONTAL_SCROLLBAR_VISIBILITY_VALUES,
  isRuntimeConfiguredAndEnabled,
  isSameAgentModelFavorite,
  KANBAN_EMPTY_COLUMN_DISPLAY_VALUES,
  KANBAN_TASK_CARD_VIEW_VALUES,
  kanbanSettingsSchema,
  persistedGlobalConfigV2Schema,
  repoActionCommandLines,
  repoConfigSchema,
  effectiveRepoActionsSchema,
  antigravityRuntimeConfigSchema,
  resolveAntigravitySessionMode,
  resolveCodexEffectivePolicy,
  resolveHorizontalScrollbarVisibility,
  reusablePromptSchema,
  reusablePromptsSchema,
  settingsSnapshotSaveInputSchema,
  settingsSnapshotSchema,
} from "./config-schemas";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

const baseRepoConfigInput = {
  workspaceId: "repo",
  workspaceName: "Repo",
  checkout: { runnerId: RUNNER_ID, repoPath: "/repo" },
  defaultTargetBranch: { remote: "origin", branch: "main" },
};

const expectedDefaultChatSettings = {
  steerMessagesByDefault: false,
  showThinkingMessages: false,
  groupToolCalls: true,
  collapseFinishedToolCalls: true,
  expandFileDiffsByDefault: true,
  diffStyle: "split",
  diffIndicators: "bars",
  diffHeight: "full",
  lineOverflow: "wrap",
  hunkSeparators: "line-info",
  showConversationMinimap: true,
  autoResumeAfterUsageLimits: true,
  composerPredictions: true,
} as const;

/** The policy of a resolution that the test expects to succeed. */
const policyOf = (...input: Parameters<typeof resolveCodexEffectivePolicy>) => {
  const resolution = resolveCodexEffectivePolicy(...input);
  if (!resolution.ok) throw new Error(resolution.problem);
  return resolution.policy;
};

describe("config-schemas", () => {
  test("settings edits distinguish role creation, updates, removal, and unchanged roles", () => {
    const role = { id: "review", name: "Reviewer", systemPrompt: "Review code." };
    expect(settingsSnapshotSaveInputSchema.parse({}).customAgentRoles).toBeUndefined();
    expect(
      settingsSnapshotSaveInputSchema.parse({
        customAgentRoles: {
          create: [role],
          update: { existing: { name: "New name" } },
          remove: ["old"],
        },
      }).customAgentRoles,
    ).toEqual({ create: [role], update: { existing: { name: "New name" } }, remove: ["old"] });
    expect(
      settingsSnapshotSaveInputSchema.safeParse({
        customAgentRoles: { create: [{ ...role, name: " " }] },
      }).success,
    ).toBe(false);
  });

  test("encodes only edited leaves and retains explicit clear intent", () => {
    const before = settingsSnapshotSchema.parse({
      theme: "light",
      system: { preferredOpenInToolId: "zed" },
      workspaces: {
        repo: { ...baseRepoConfigInput },
      },
    });
    const after = structuredClone(before);
    after.system = {};
    after.workspaces.repo!.defaultTargetBranch = { branch: "main" };
    after.chat.showThinkingMessages = true;
    expect(diffSettingsSnapshot(before, after)).toEqual({
      global: {
        system: { preferredOpenInToolId: { type: "clear" } },
        chat: { showThinkingMessages: true },
      },
      workspaces: {
        repo: { defaultTargetBranch: { remote: { type: "clear" } } },
      },
    });
  });

  test("uses version 4 runtime paths and retains the version 2 schema", () => {
    const current = globalConfigSchema.parse({ version: 4 });
    const legacy = persistedGlobalConfigV2Schema.parse({
      version: 2,
      agentRuntimes: {
        opencode: { enabled: true },
        codex: { enabled: false },
        claude: { enabled: true },
      },
    });

    expect(current.version).toBe(4);
    expect(current.agentRuntimes.opencode.executablePath).toBe("");
    expect(current.agentRuntimes.codex.executablePath).toBe("");
    expect(current.agentRuntimes.claude.executablePath).toBe("");
    expect(current.autopilot.alwaysStartQaReviewsFresh).toBe(false);
    expect(legacy.agentRuntimes.opencode).toEqual({ enabled: true });
    expect(legacy.autopilot.alwaysStartQaReviewsFresh).toBe(false);
    expect(globalConfigSchema.safeParse(legacy).success).toBe(false);
  });

  test("requires an executable path in current runtime settings", () => {
    expect(
      settingsSnapshotSchema.safeParse({
        theme: "light",
        git: { defaultMergeMethod: "merge_commit" },
        general: { openAgentStudioTabOnBackgroundSessionStart: true },
        appearance: { horizontalScrollbarVisibility: "system" },
        chat: expectedDefaultChatSettings,
        reusablePrompts: [],
        kanban: DEFAULT_KANBAN_SETTINGS,
        autopilot: { rules: [] },
        agentRuntimes: {
          opencode: { enabled: true },
          codex: { enabled: false },
          claude: { enabled: false },
        },
        workspaces: {},
        globalPromptOverrides: {},
        globalPromptAppends: {},
      }).success,
    ).toBe(false);
  });

  test("accepts sparse edits without filling omitted fields and rejects snapshot replacements", () => {
    expect(
      settingsSnapshotSaveInputSchema.parse({ global: { git: { defaultMergeMethod: "squash" } } }),
    ).toEqual({ global: { git: { defaultMergeMethod: "squash" } } });
    expect(settingsSnapshotSaveInputSchema.parse({})).toEqual({});
    expect(
      settingsSnapshotSaveInputSchema.safeParse(settingsSnapshotSchema.parse({ theme: "light" }))
        .success,
    ).toBe(false);
    expect(
      settingsSnapshotSaveInputSchema.safeParse({ global: { agentModelFavorites: [] } }).success,
    ).toBe(false);
    expect(
      settingsSnapshotSaveInputSchema.safeParse({
        workspaces: {
          repo: { checkout: { runnerId: RUNNER_ID, worktreeBasePath: { type: "clear" } } },
        },
      }).success,
    ).toBe(false);
  });

  test("defaults missing agent model favorites and canonicalizes exact tuples", () => {
    const snapshot = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });
    const globalConfig = globalConfigSchema.parse({
      version: 4,
      theme: "light",
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });
    const favorites = agentModelFavoritesSchema.parse([
      {
        runtimeKind: "opencode",
        runtimeProfileId: "opencode",
        providerId: " openai ",
        modelId: " gpt-5 ",
      },
      { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
      { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
      {
        runtimeKind: "codex",
        runtimeProfileId: "codex:work",
        providerId: "openai",
        modelId: "gpt-5",
      },
      { runtimeKind: "opencode", providerId: "proxy", modelId: "gpt-5" },
    ]);

    expect(snapshot.agentModelFavorites).toEqual([]);
    expect(globalConfig.agentModelFavorites).toEqual([]);
    expect(favorites).toEqual([
      { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
      { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
      {
        runtimeKind: "codex",
        runtimeProfileId: "codex:work",
        providerId: "openai",
        modelId: "gpt-5",
      },
      { runtimeKind: "opencode", providerId: "proxy", modelId: "gpt-5" },
    ]);
    expect(agentModelFavoriteKey(favorites[0])).toBe(
      "opencode\u0000opencode\u0000openai\u0000gpt-5",
    );
    expect(agentModelFavoriteKey(favorites[2])).toBe(
      "codex\u0000codex:work\u0000openai\u0000gpt-5",
    );
    expect(isSameAgentModelFavorite(favorites[0], favorites[0])).toBe(true);
    expect(
      isSameAgentModelFavorite(favorites[0], {
        ...favorites[0],
        runtimeProfileId: "opencode",
      }),
    ).toBe(true);
    expect(isSameAgentModelFavorite(favorites[1], favorites[2])).toBe(false);
    expect(isSameAgentModelFavorite(null, null)).toBe(true);
  });

  test("rejects blank or cross-runtime agent model favorite identifiers", () => {
    expect(() =>
      agentModelFavoritesSchema.parse([
        { runtimeKind: "opencode", providerId: "   ", modelId: "gpt-5" },
      ]),
    ).toThrow("Favorite provider id cannot be blank.");
    expect(() =>
      agentModelFavoritesSchema.parse([
        { runtimeKind: "opencode", providerId: "openai", modelId: "   " },
      ]),
    ).toThrow("Favorite model id cannot be blank.");
    const mismatch = agentModelFavoritesSchema.safeParse([
      {
        runtimeKind: "codex",
        runtimeProfileId: "claude",
        providerId: "codex",
        modelId: "gpt-6.3-astra",
      },
    ]);
    expect(mismatch.success).toBe(false);
    if (!mismatch.success) {
      expect(mismatch.error.issues[0]?.message).toBe(
        'Runtime profile "claude" does not match runtime "codex".',
      );
    }
  });

  test("defaults actions to an empty list with no default", () => {
    const parsed = repoConfigSchema.parse(baseRepoConfigInput);
    expect(parsed.actions).toEqual({ items: [], defaultActionId: null });
  });

  test("defaults repository Git config to no provider", () => {
    const parsed = repoConfigSchema.parse(baseRepoConfigInput);
    expect(parsed.git).toEqual({});
  });

  test("ignores legacy trusted hook fields", () => {
    const parsed = repoConfigSchema.parse({
      ...baseRepoConfigInput,
      trustedHooks: true,
      trustedHooksFingerprint: "legacy-fingerprint",
    });

    expect(parsed).not.toHaveProperty("trustedHooks");
    expect(parsed).not.toHaveProperty("trustedHooksFingerprint");
  });

  test("trims action fields and keeps list order", () => {
    const parsed = repoConfigSchema.parse({
      ...baseRepoConfigInput,
      actions: {
        items: [
          {
            id: " setup ",
            icon: "configure",
            name: " Install ",
            command: " bun install \n bun run build ",
            runOnWorktreeCreate: true,
            waitBeforeAgentStart: true,
          },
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
    });

    expect(parsed.actions).toEqual({
      items: [
        {
          id: "setup",
          icon: "configure",
          name: "Install",
          command: "bun install \n bun run build",
          runOnWorktreeCreate: true,
          waitBeforeAgentStart: true,
        },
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
    });
  });

  test("rejects blank action names and commands", () => {
    const action = {
      id: "dev",
      icon: "play",
      name: "Dev",
      command: "bun run dev",
      runOnWorktreeCreate: false,
      waitBeforeAgentStart: false,
    };
    expect(() =>
      repoConfigSchema.parse({
        ...baseRepoConfigInput,
        actions: { items: [{ ...action, name: "  " }], defaultActionId: "dev" },
      }),
    ).toThrow("Action name cannot be blank.");
    expect(() =>
      repoConfigSchema.parse({
        ...baseRepoConfigInput,
        actions: { items: [{ ...action, command: "  " }], defaultActionId: "dev" },
      }),
    ).toThrow("Action command cannot be blank.");
  });

  test("rejects duplicate action ids, a wait without worktree creation, and a missing effective default", () => {
    const action = {
      id: "dev",
      icon: "play",
      name: "Dev",
      command: "bun run dev",
      runOnWorktreeCreate: false,
      waitBeforeAgentStart: false,
    };
    expect(() =>
      repoConfigSchema.parse({
        ...baseRepoConfigInput,
        actions: { items: [action, { ...action, id: " dev " }], defaultActionId: "dev" },
      }),
    ).toThrow("Duplicate action id: dev");
    expect(() =>
      repoConfigSchema.parse({
        ...baseRepoConfigInput,
        actions: { items: [{ ...action, waitBeforeAgentStart: true }], defaultActionId: "dev" },
      }),
    ).toThrow("can make the agent wait only when it runs on worktree creation.");
    expect(() =>
      effectiveRepoActionsSchema.parse({ items: [action], defaultActionId: null }),
    ).toThrow("The default action must be one of the repository actions.");
    expect(() =>
      effectiveRepoActionsSchema.parse({ items: [action], defaultActionId: "missing" }),
    ).toThrow("The default action must be one of the repository actions.");
    expect(() => effectiveRepoActionsSchema.parse({ items: [], defaultActionId: "dev" })).toThrow(
      "A repository with no actions cannot have a default action.",
    );
  });

  test("accepts a local default action that names an action of the shared settings file", () => {
    const parsed = repoConfigSchema.parse({
      ...baseRepoConfigInput,
      actions: { items: [], defaultActionId: "repository-action" },
    });
    expect(parsed.actions).toEqual({ items: [], defaultActionId: "repository-action" });
  });

  test("rejects an action command that has only blank and comment lines", () => {
    expect(() =>
      repoConfigSchema.parse({
        ...baseRepoConfigInput,
        actions: {
          items: [
            {
              id: "setup",
              icon: "configure",
              name: "Setup",
              command: "# install later\n\n  # and build",
              runOnWorktreeCreate: true,
              waitBeforeAgentStart: true,
            },
          ],
          defaultActionId: "setup",
        },
      }),
    ).toThrow("Add a command line. Lines that start with # are comments.");
  });

  test("lists the action lines without blank lines, comments, or outer spaces", () => {
    expect(repoActionCommandLines("# setup\r\nbun install\n\n  bun test  \n  # done")).toEqual([
      "bun install",
      "bun test",
    ]);
    expect(repoActionCommandLines("# later\n ")).toEqual([]);
  });

  test("requires explicit repo runtime kind", () => {
    expect(() => repoConfigSchema.parse({})).toThrow();
  });

  test("round-trips the repository default model and strips the legacy runtime kind", () => {
    const parsed = repoConfigSchema.parse({
      ...baseRepoConfigInput,
      defaultModel: {
        runtimeKind: "claude",
        providerId: "anthropic",
        modelId: "claude-sonnet-4",
        variant: "thinking",
        profileId: "reviewer",
      },
    });

    expect(parsed).not.toHaveProperty("defaultRuntimeKind");
    expect(parsed.defaultModel).toEqual({
      runtimeKind: "claude",
      providerId: "anthropic",
      modelId: "claude-sonnet-4",
      variant: "thinking",
      profileId: "reviewer",
    });
  });

  test("treats a null repository default model as no default", () => {
    const parsed = repoConfigSchema.parse({
      ...baseRepoConfigInput,
      defaultModel: null,
    });

    expect(parsed.defaultModel).toBeUndefined();
  });

  test("leaves the workspace abbreviation and the tile color absent by default", () => {
    const parsed = repoConfigSchema.parse(baseRepoConfigInput);

    expect(parsed).not.toHaveProperty("abbreviation");
    expect(parsed).not.toHaveProperty("tileColor");
  });

  test("clears the workspace abbreviation and the tile color on null", () => {
    const parsed = repoConfigSchema.parse({
      ...baseRepoConfigInput,
      abbreviation: null,
      tileColor: null,
    });

    expect(parsed.abbreviation).toBeUndefined();
    expect(parsed.tileColor).toBeUndefined();
  });

  test("trims the workspace abbreviation and keeps its letter case", () => {
    const parsed = repoConfigSchema.parse({
      ...baseRepoConfigInput,
      abbreviation: " iOS ",
    });

    expect(parsed.abbreviation).toBe("iOS");
  });

  test("rejects an abbreviation that is blank or longer than 3 characters", () => {
    expect(() => repoConfigSchema.parse({ ...baseRepoConfigInput, abbreviation: "   " })).toThrow(
      "Abbreviation cannot be blank.",
    );
    expect(() =>
      repoConfigSchema.parse({ ...baseRepoConfigInput, abbreviation: "ABCD" }),
    ).toThrow();
  });

  test("normalizes a tile color to lower case", () => {
    const parsed = repoConfigSchema.parse({
      ...baseRepoConfigInput,
      tileColor: "#3B82F6",
    });

    expect(parsed.tileColor).toBe("#3b82f6");
  });

  test("names the field and the accepted form for a stored tile color that is not a hex value", () => {
    expect(() => repoConfigSchema.parse({ ...baseRepoConfigInput, tileColor: "blue" })).toThrow(
      "Tile color must be a 6-digit RGB hex value, such as #3b82f6.",
    );
    expect(() => repoConfigSchema.parse({ ...baseRepoConfigInput, tileColor: "3b82f6" })).toThrow(
      "Tile color must be a 6-digit RGB hex value, such as #3b82f6.",
    );
  });

  test("rejects a workspace record whose abbreviation or tile color is malformed", () => {
    const baseRecord = {
      workspaceId: "repo",
      workspaceName: "Repo",
      abbreviation: null,
      tileColor: null,
      isActive: true,
      checkout: {
        runnerId: RUNNER_ID,
        repoPath: "/repo",
        hasConfig: true,
        configuredWorktreeBasePath: null,
        defaultWorktreeBasePath: null,
        effectiveWorktreeBasePath: null,
      },
    };

    expect(workspaceRecordSchema.parse(baseRecord).abbreviation).toBeNull();
    expect(
      workspaceRecordSchema.parse({ ...baseRecord, abbreviation: "iOS", tileColor: "#f08c00" }),
    ).toMatchObject({ abbreviation: "iOS", tileColor: "#f08c00" });
    expect(() => workspaceRecordSchema.parse({ ...baseRecord, abbreviation: "ABCD" })).toThrow();
    expect(() => workspaceRecordSchema.parse({ ...baseRecord, tileColor: "blue" })).toThrow(
      "Tile color must be a 6-digit RGB hex value, such as #3b82f6.",
    );
  });

  test("defaults kanban settings for existing snapshots", () => {
    const parsed = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });

    expect(parsed.kanban.doneVisibleDays).toBe(1);
    expect(parsed.kanban.emptyColumnDisplay).toBe("show");
    expect(parsed.reusablePrompts).toEqual([]);
  });

  test("defaults general background Agent Studio tab setting for existing snapshots", () => {
    const parsed = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });

    expect(parsed.general.openAgentStudioTabOnBackgroundSessionStart).toBe(true);
  });

  test("defaults appearance settings for existing configs and snapshots", () => {
    const snapshot = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });
    const globalConfig = globalConfigSchema.parse({
      version: 4,
      theme: "light",
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });

    expect(snapshot.appearance).toEqual(DEFAULT_APPEARANCE_SETTINGS);
    expect(globalConfig.appearance).toEqual(DEFAULT_APPEARANCE_SETTINGS);
  });

  test("defaults existing appearance settings to task grouping and rejects unknown modes", () => {
    expect(appearanceSettingsSchema.parse({ horizontalScrollbarVisibility: "hide" })).toEqual({
      horizontalScrollbarVisibility: "hide",
      sidebarSessionGrouping: "task",
    });
    for (const sidebarSessionGrouping of ["task", "none"] as const) {
      expect(
        appearanceSettingsSchema.parse({ sidebarSessionGrouping }).sidebarSessionGrouping,
      ).toBe(sidebarSessionGrouping);
    }
    expect(() => appearanceSettingsSchema.parse({ sidebarSessionGrouping: "role" })).toThrow();
  });

  test("accepts and rejects horizontal scrollbar appearance modes", () => {
    for (const horizontalScrollbarVisibility of HORIZONTAL_SCROLLBAR_VISIBILITY_VALUES) {
      expect(
        appearanceSettingsSchema.parse({
          horizontalScrollbarVisibility,
        }).horizontalScrollbarVisibility,
      ).toBe(horizontalScrollbarVisibility);
    }

    expect(() =>
      appearanceSettingsSchema.parse({
        horizontalScrollbarVisibility: "auto",
      }),
    ).toThrow();
  });

  test("resolves horizontal scrollbar visibility from explicit modes and supported platforms", () => {
    expect(resolveHorizontalScrollbarVisibility("show")).toBe("show");
    expect(resolveHorizontalScrollbarVisibility("hide")).toBe("hide");
    expect(resolveHorizontalScrollbarVisibility("system", "win32")).toBe("show");
    expect(resolveHorizontalScrollbarVisibility("system", "linux")).toBe("show");
    expect(resolveHorizontalScrollbarVisibility("system", "darwin")).toBe("hide");
  });

  test("requires a supported platform for system horizontal scrollbar visibility", () => {
    expect(APP_PLATFORM_VALUES).toEqual(["win32", "linux", "darwin"]);
    expect(appPlatformSchema.parse("linux")).toBe("linux");
    expect(() => resolveHorizontalScrollbarVisibility("system")).toThrow(
      "A supported app platform is required to resolve System default horizontal scrollbar visibility.",
    );
    expect(() =>
      // @ts-expect-error This negative test verifies rejection of an unsupported platform.
      resolveHorizontalScrollbarVisibility("system", "freebsd"),
    ).toThrow("Unsupported app platform for horizontal scrollbar visibility: freebsd");
  });

  test("defaults agent runtime enablement for global config and snapshots", () => {
    const snapshot = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });
    const globalConfig = globalConfigSchema.parse({
      version: 4,
      theme: "light",
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });

    expect(snapshot.agentRuntimes).toEqual(DEFAULT_AGENT_RUNTIMES);
    expect(globalConfig.agentRuntimes).toEqual(DEFAULT_AGENT_RUNTIMES);
    expect(DEFAULT_AGENT_RUNTIMES.claude).toEqual({
      enabled: false,
      executablePath: "",
      defaults: {},
      roleOverrides: {},
    });
  });

  test("defaults missing and enabled-only codex runtime config", () => {
    const missing = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });
    const enabledOnly = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      agentRuntimes: { codex: { enabled: true, executablePath: "/bin/codex" } },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });

    expect(missing.agentRuntimes.codex).toEqual({
      enabled: false,
      executablePath: "",
      defaults: DEFAULT_CODEX_RUNTIME_POLICY,
      roleOverrides: {},
    });
    expect(enabledOnly.agentRuntimes.codex).toEqual({
      enabled: true,
      executablePath: "/bin/codex",
      defaults: DEFAULT_CODEX_RUNTIME_POLICY,
      roleOverrides: {},
    });
  });

  test("preserves enabled-only opencode and unknown runtime config", () => {
    const parsed = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      agentRuntimes: {
        opencode: { enabled: false, executablePath: "/bin/opencode" },
        custom: { enabled: true, executablePath: "/bin/custom" },
      },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });

    expect(parsed.agentRuntimes.opencode).toEqual({
      enabled: false,
      executablePath: "/bin/opencode",
      defaults: { rules: [] },
      roleOverrides: {},
    });
    expect(parsed.agentRuntimes.custom).toEqual({
      enabled: true,
      executablePath: "/bin/custom",
    });
  });

  test("accepts narrow codex policy values and role overrides", () => {
    const parsed = codexRuntimeConfigSchema.parse({
      enabled: true,
      executablePath: "/bin/codex",
      defaults: {
        sandboxMode: "workspace-write",
        approvalPolicy: "on-request",
        approvalsReviewer: "auto_review",
        commandNetworkAccess: true,
      },
      roleOverrides: {
        spec: { sandboxMode: "read-only", approvalPolicy: "untrusted" },
        planner: { approvalsReviewer: "user" },
        build: { sandboxMode: "workspace-write" },
        qa: { commandNetworkAccess: false },
      },
    });

    expect(parsed.roleOverrides.build?.sandboxMode).toBe("workspace-write");
  });

  test("resolves codex policy with override precedence and builder inheritance adjustment", () => {
    const config = codexRuntimeConfigSchema.parse({
      enabled: true,
      executablePath: "/bin/codex",
      defaults: {
        sandboxMode: "read-only",
        approvalPolicy: "untrusted",
        approvalsReviewer: "auto_review",
        commandNetworkAccess: true,
      },
      roleOverrides: {
        qa: { sandboxMode: "workspace-write", commandNetworkAccess: true },
      },
    });

    expect(policyOf(config, "qa", false)).toEqual({
      sandboxMode: "workspace-write",
      approvalPolicy: "untrusted",
      approvalsReviewer: "auto_review",
      approvalsReviewerApplies: true,
      commandNetworkAccess: true,
    });
    expect(policyOf(config, "spec", false)).toEqual({
      sandboxMode: "read-only",
      approvalPolicy: "untrusted",
      approvalsReviewer: "auto_review",
      approvalsReviewerApplies: true,
      commandNetworkAccess: true,
    });
    expect(policyOf(config, "build", true)).toEqual({
      sandboxMode: "workspace-write",
      approvalPolicy: "untrusted",
      approvalsReviewer: "auto_review",
      approvalsReviewerApplies: true,
      commandNetworkAccess: true,
      adjustmentReason:
        "Build role requires workspace-write when sandboxMode is inherited from read-only.",
    });
  });

  test("rejects a read-only Codex sandbox override for a role version that writes", () => {
    const config = codexRuntimeConfigSchema.parse({
      enabled: true,
      executablePath: "/bin/codex",
      roleOverrides: { build: { sandboxMode: "read-only" } },
    });

    expect(policyOf(config, "build", false).sandboxMode).toBe("read-only");
    expect(resolveCodexEffectivePolicy(config, "build", true)).toEqual({
      ok: false,
      problem: expect.stringContaining(
        "Codex build role sandboxMode cannot be read-only, because this version of the role writes",
      ),
    });
  });

  test("resolves codex policy from defaults when no workflow role is supplied", () => {
    const config = codexRuntimeConfigSchema.parse({
      enabled: true,
      executablePath: "/bin/codex",
      defaults: {
        sandboxMode: "workspace-write",
        approvalPolicy: "on-request",
        approvalsReviewer: "auto_review",
        commandNetworkAccess: true,
      },
      roleOverrides: {
        qa: { sandboxMode: "read-only", approvalsReviewer: "user" },
      },
    });

    expect(policyOf(config, null, false)).toEqual({
      sandboxMode: "workspace-write",
      approvalPolicy: "on-request",
      approvalsReviewer: "auto_review",
      approvalsReviewerApplies: true,
      commandNetworkAccess: true,
    });
  });

  test("allows dangerous explicit codex read-only role overrides", () => {
    const config = codexRuntimeConfigSchema.parse({
      enabled: true,
      executablePath: "/bin/codex",
      roleOverrides: {
        spec: { approvalPolicy: "never" },
        qa: { sandboxMode: "danger-full-access" },
      },
    });

    expect(policyOf(config, "spec", false)).toMatchObject({
      approvalPolicy: "never",
      approvalsReviewerApplies: false,
    });
    expect(policyOf(config, "qa", false)).toMatchObject({
      sandboxMode: "danger-full-access",
      commandNetworkAccess: false,
    });
  });

  test("allows dangerous inherited codex policy for read-only roles", () => {
    const config = codexRuntimeConfigSchema.parse({
      enabled: true,
      executablePath: "/bin/codex",
      defaults: {
        sandboxMode: "danger-full-access",
        approvalPolicy: "never",
        approvalsReviewer: "user",
        commandNetworkAccess: false,
      },
    });

    expect(policyOf(config, "spec", false)).toMatchObject({
      sandboxMode: "danger-full-access",
      approvalPolicy: "never",
    });
    expect(policyOf(config, "planner", false)).toMatchObject({
      sandboxMode: "danger-full-access",
      approvalPolicy: "never",
    });
  });

  test("creates fresh codex default policy objects for each parse", () => {
    const first = codexRuntimeConfigSchema.parse({ enabled: true, executablePath: "/bin/codex" });
    const second = codexRuntimeConfigSchema.parse({
      enabled: true,
      executablePath: "/bin/codex",
    });
    const firstSnapshot = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });
    const secondSnapshot = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });

    expect(first.defaults).toEqual(DEFAULT_CODEX_RUNTIME_POLICY);
    expect(first.defaults).not.toBe(DEFAULT_CODEX_RUNTIME_POLICY);
    expect(first.defaults).not.toBe(second.defaults);
    expect(firstSnapshot.agentRuntimes.codex.defaults).not.toBe(
      secondSnapshot.agentRuntimes.codex.defaults,
    );
  });

  test("rejects invalid codex values and out-of-scope keys", () => {
    const baseConfig = { enabled: true, executablePath: "/usr/local/bin/codex" } as const;
    for (const value of ["on-failure", "guardian_subagent", { mode: "on-request" }]) {
      expect(() =>
        codexRuntimeConfigSchema.parse({ ...baseConfig, defaults: { approvalPolicy: value } }),
      ).toThrow();
    }

    for (const key of [
      "sandboxMode",
      "approvalPolicy",
      "guardian_subagent",
      "networkProxy",
      "domainPolicy",
      "writableRoots",
      "permissionProfile",
      "webSearch",
    ]) {
      expect(() => codexRuntimeConfigSchema.parse({ ...baseConfig, [key]: true })).toThrow();
    }

    expect(
      codexRuntimeConfigSchema.safeParse({ ...baseConfig, roleOverrides: { " ": {} } }).success,
    ).toBe(false);
    expect(() =>
      codexRuntimeConfigSchema.parse({
        ...baseConfig,
        defaults: { sandboxMode: "workspace" },
      }),
    ).toThrow();
  });

  test("roundtrips explicit disabled background Agent Studio tab setting", () => {
    const parsed = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      general: { openAgentStudioTabOnBackgroundSessionStart: false },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });

    expect(parsed.general.openAgentStudioTabOnBackgroundSessionStart).toBe(false);
  });

  test("parses global chat preferences", () => {
    const parsed = chatSettingsSchema.parse({ showThinkingMessages: true });

    expect(parsed).toEqual({
      ...expectedDefaultChatSettings,
      showThinkingMessages: true,
    });
  });

  test("defaults file diff expansion for older chat settings", () => {
    const parsed = chatSettingsSchema.parse({ showThinkingMessages: false });

    expect(parsed).toEqual(expectedDefaultChatSettings);
  });

  test("defaults chat diff display settings for older chat settings", () => {
    const parsedSnapshot = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      chat: { showThinkingMessages: true },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });
    const parsedGlobalConfig = globalConfigSchema.parse({
      version: 4,
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });

    expect(chatSettingsSchema.parse({})).toEqual(expectedDefaultChatSettings);
    expect(parsedSnapshot.chat).toEqual({
      ...expectedDefaultChatSettings,
      showThinkingMessages: true,
    });
    expect(parsedGlobalConfig.chat).toEqual(expectedDefaultChatSettings);
  });

  test("roundtrips explicit chat send and display settings", () => {
    const parsedSnapshot = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      chat: {
        steerMessagesByDefault: true,
        showThinkingMessages: true,
        groupToolCalls: true,
        collapseFinishedToolCalls: true,
        expandFileDiffsByDefault: false,
        diffStyle: "unified",
        diffIndicators: "classic",
        diffHeight: "scroll",
        lineOverflow: "scroll",
        hunkSeparators: "metadata",
        showConversationMinimap: false,
      },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });
    const parsedGlobalConfig = globalConfigSchema.parse({
      version: 4,
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      chat: {
        steerMessagesByDefault: true,
        showThinkingMessages: false,
        groupToolCalls: true,
        collapseFinishedToolCalls: true,
        expandFileDiffsByDefault: false,
        diffStyle: "unified",
        diffIndicators: "none",
        diffHeight: "scroll",
        lineOverflow: "scroll",
        hunkSeparators: "simple",
      },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });

    expect(parsedSnapshot.chat).toEqual({
      steerMessagesByDefault: true,
      showThinkingMessages: true,
      groupToolCalls: true,
      collapseFinishedToolCalls: true,
      expandFileDiffsByDefault: false,
      diffStyle: "unified",
      diffIndicators: "classic",
      diffHeight: "scroll",
      lineOverflow: "scroll",
      hunkSeparators: "metadata",
      showConversationMinimap: false,
      autoResumeAfterUsageLimits: true,
      composerPredictions: true,
    });
    expect(parsedGlobalConfig.chat).toEqual({
      steerMessagesByDefault: true,
      showThinkingMessages: false,
      groupToolCalls: true,
      collapseFinishedToolCalls: true,
      expandFileDiffsByDefault: false,
      diffStyle: "unified",
      diffIndicators: "none",
      diffHeight: "scroll",
      lineOverflow: "scroll",
      hunkSeparators: "simple",
      showConversationMinimap: true,
      autoResumeAfterUsageLimits: true,
      composerPredictions: true,
    });
  });

  test("reads the composer prediction setting, on by default", () => {
    expect(chatSettingsSchema.parse({}).composerPredictions).toBe(true);
    expect(chatSettingsSchema.parse({ composerPredictions: false }).composerPredictions).toBe(
      false,
    );
  });

  test("accepts every supported chat diff display value", () => {
    expect(DEFAULT_CHAT_SETTINGS).toEqual(expectedDefaultChatSettings);

    for (const diffStyle of CHAT_DIFF_STYLE_VALUES) {
      expect(chatSettingsSchema.parse({ diffStyle }).diffStyle).toBe(diffStyle);
    }
    for (const diffIndicators of CHAT_DIFF_INDICATOR_VALUES) {
      expect(chatSettingsSchema.parse({ diffIndicators }).diffIndicators).toBe(diffIndicators);
    }
    for (const diffHeight of CHAT_DIFF_HEIGHT_VALUES) {
      expect(chatSettingsSchema.parse({ diffHeight }).diffHeight).toBe(diffHeight);
    }
    for (const lineOverflow of CHAT_LINE_OVERFLOW_VALUES) {
      expect(chatSettingsSchema.parse({ lineOverflow }).lineOverflow).toBe(lineOverflow);
    }
    for (const hunkSeparators of CHAT_HUNK_SEPARATOR_VALUES) {
      expect(chatSettingsSchema.parse({ hunkSeparators }).hunkSeparators).toBe(hunkSeparators);
    }
  });

  test("rejects invalid explicit chat settings", () => {
    const invalidCases: Array<[string, Record<string, JSONType>]> = [
      ["steerMessagesByDefault", { steerMessagesByDefault: "true" }],
      ["steerMessagesByDefault", { steerMessagesByDefault: null }],
      ["showConversationMinimap", { showConversationMinimap: "false" }],
      ["diffStyle", { diffStyle: "side-by-side" }],
      ["diffIndicators", { diffIndicators: "glyphs" }],
      ["diffHeight", { diffHeight: "auto" }],
      ["lineOverflow", { lineOverflow: "clip" }],
      ["hunkSeparators", { hunkSeparators: "custom" }],
    ];

    for (const [field, input] of invalidCases) {
      const result = chatSettingsSchema.safeParse(input);

      expect(result.success).toBe(false);
      if (result.success) {
        throw new Error(`Expected ${field} to reject invalid values`);
      }
      expect(result.error.issues.some((issue) => issue.path.includes(field))).toBe(true);
    }
  });

  test("defaults reusable prompts to an empty array", () => {
    const parsed = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      chat: { showThinkingMessages: true },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });

    expect(parsed.reusablePrompts).toEqual([]);
  });

  test("trims and roundtrips valid reusable prompts", () => {
    const parsed = reusablePromptSchema.parse({
      id: " prompt-1 ",
      name: " review-file ",
      description: " Review a file ",
      content: " Review this:\n$ARGUMENTS ",
    });

    expect(parsed).toEqual({
      id: "prompt-1",
      name: "review-file",
      description: "Review a file",
      content: "Review this:\n$ARGUMENTS",
    });
  });

  test("rejects invalid reusable prompt fields", () => {
    expect(() =>
      reusablePromptsSchema.parse([
        { id: "prompt-1", name: "bad name", description: "", content: "Body" },
      ]),
    ).toThrow("Reusable prompt name must contain only letters");

    expect(() =>
      reusablePromptsSchema.parse([
        { id: "prompt-1", name: "review", description: "", content: "  " },
      ]),
    ).toThrow("Reusable prompt content cannot be blank.");
  });

  test("rejects duplicate reusable prompt names case-insensitively", () => {
    expect(() =>
      reusablePromptsSchema.parse([
        { id: "prompt-1", name: "review", description: "", content: "Body" },
        { id: "prompt-2", name: " Review ", description: "", content: "Body" },
      ]),
    ).toThrow("Duplicate reusable prompt name: Review");
  });

  test("reports duplicate reusable prompt names against the first occurrence", () => {
    const result = reusablePromptsSchema.safeParse([
      { id: "prompt-1", name: "review", description: "", content: "Body" },
      { id: "prompt-2", name: " Review ", description: "", content: "Body" },
      { id: "prompt-3", name: "REVIEW", description: "", content: "Body" },
    ]);

    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error("duplicate names should fail validation");
    }
    expect(result.error.issues.map((issue) => issue.path.join("."))).toEqual([
      "1.name",
      "0.name",
      "2.name",
      "0.name",
    ]);
  });

  test("rejects duplicate reusable prompt ids", () => {
    expect(() =>
      reusablePromptsSchema.parse([
        { id: "prompt-1", name: "review", description: "", content: "Body" },
        {
          id: " prompt-1 ",
          name: "summarize",
          description: "",
          content: "Body",
        },
      ]),
    ).toThrow("Duplicate reusable prompt id: prompt-1");
  });

  test("defaults missing kanban empty-column display to show", () => {
    const parsed = kanbanSettingsSchema.parse({ doneVisibleDays: 4 });

    expect(parsed).toEqual({
      doneVisibleDays: 4,
      emptyColumnDisplay: "show",
      taskCardView: "normal",
    });
  });

  test("accepts every supported kanban empty-column display mode", () => {
    for (const emptyColumnDisplay of KANBAN_EMPTY_COLUMN_DISPLAY_VALUES) {
      expect(kanbanSettingsSchema.parse({ doneVisibleDays: 1, emptyColumnDisplay })).toEqual({
        doneVisibleDays: 1,
        emptyColumnDisplay,
        taskCardView: "normal",
      });
    }
  });

  test("accepts supported kanban task card views and rejects other values", () => {
    for (const taskCardView of KANBAN_TASK_CARD_VIEW_VALUES) {
      expect(kanbanSettingsSchema.parse({ doneVisibleDays: 1, taskCardView }).taskCardView).toBe(
        taskCardView,
      );
    }
    expect(() =>
      kanbanSettingsSchema.parse({ doneVisibleDays: 1, taskCardView: "dense" }),
    ).toThrow();
  });

  test("rejects invalid kanban empty-column display modes", () => {
    expect(() =>
      kanbanSettingsSchema.parse({
        doneVisibleDays: 1,
        emptyColumnDisplay: "compact",
      }),
    ).toThrow();
  });

  test("defaults to no autopilot rules", () => {
    const parsed = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });

    expect(parsed.autopilot.rules).toEqual([]);
    expect(parsed.autopilot.alwaysStartQaReviewsFresh).toBe(false);
  });

  test("preserves explicit Autopilot fresh QA settings through snapshot save validation", () => {
    const snapshot = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
      autopilot: {
        alwaysStartQaReviewsFresh: true,
        rules: [],
      },
    });

    const saveInput = settingsSnapshotSaveInputSchema.parse({ autopilot: snapshot.autopilot });

    expect(saveInput.autopilot?.alwaysStartQaReviewsFresh).toBe(true);
    expect(autopilotSettingsSchema.parse({ rules: [] }).alwaysStartQaReviewsFresh).toBe(false);
    expect(
      autopilotSettingsSchema.parse({ alwaysStartQaReviewsFresh: false, rules: [] })
        .alwaysStartQaReviewsFresh,
    ).toBe(false);
    expect(
      autopilotSettingsSchema.safeParse({ alwaysStartQaReviewsFresh: "true", rules: [] }).success,
    ).toBe(false);
  });

  test("creates a fresh autopilot default for each parse", () => {
    expect(createDefaultAutopilotSettings().alwaysStartQaReviewsFresh).toBe(false);
    const first = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });
    const second = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });

    expect(first.autopilot).not.toBe(second.autopilot);
    expect(first.autopilot.rules).not.toBe(second.autopilot.rules);
  });

  test("keeps the autopilot rule order and dedupes actions", () => {
    const parsed = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
      autopilot: {
        rules: [
          {
            workflowId: "openducktor-spec-plan-build",
            eventId: "taskProgressedToHumanReview",
            actionIds: ["startGeneratePullRequest", "startGeneratePullRequest"],
          },
          {
            workflowId: "openducktor-spec-plan-build",
            eventId: "taskProgressedToSpecReady",
            actionIds: ["startPlanner", "startPlanner"],
          },
        ],
      },
    });

    expect(parsed.autopilot.rules).toEqual([
      {
        workflowId: "openducktor-spec-plan-build",
        eventId: "taskProgressedToHumanReview",
        actionIds: ["startGeneratePullRequest"],
      },
      {
        workflowId: "openducktor-spec-plan-build",
        eventId: "taskProgressedToSpecReady",
        actionIds: ["startPlanner"],
      },
    ]);
  });

  test("merges duplicate rules for the same event", () => {
    const parsed = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
      autopilot: {
        rules: [
          {
            workflowId: "openducktor-spec-plan-build",
            eventId: "taskProgressedToSpecReady",
            actionIds: ["startPlanner"],
          },
          {
            workflowId: "openducktor-spec-plan-build",
            eventId: "taskProgressedToSpecReady",
            actionIds: ["startBuilder", "startPlanner"],
          },
        ],
      },
    });

    expect(parsed.autopilot.rules[0]).toEqual({
      workflowId: "openducktor-spec-plan-build",
      eventId: "taskProgressedToSpecReady",
      actionIds: ["startPlanner", "startBuilder"],
    });
  });

  test("defaults notifications for existing configs and settings snapshots", () => {
    const config = globalConfigSchema.parse({ version: 4 });
    const snapshot = settingsSnapshotSchema.parse({
      theme: "light",
      git: { defaultMergeMethod: "merge_commit" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });

    expect(config.notifications).toEqual(createDefaultNotificationSettings());
    expect(snapshot.notifications).toEqual(createDefaultNotificationSettings());
  });

  test("validates optional default model speed by runtime capability and omits it on naming models", () => {
    const parsed = repoConfigSchema.parse({
      ...baseRepoConfigInput,
      defaultModel: {
        runtimeKind: "codex",
        providerId: "openai",
        modelId: "gpt-5",
        speed: " priority ",
      },
      agentDefaults: {
        build: {
          runtimeKind: "claude",
          providerId: "anthropic",
          modelId: "claude-opus-4",
          speed: "fast",
        },
        qa: {
          runtimeKind: "codex",
          providerId: "openai",
          modelId: "gpt-5",
          speed: null,
        },
      },
    });
    expect(parsed.defaultModel).toEqual({
      runtimeKind: "codex",
      providerId: "openai",
      modelId: "gpt-5",
      speed: "priority",
    });
    expect(parsed.agentDefaults.build?.speed).toBe("fast");
    expect(parsed.agentDefaults.qa?.speed).toBeUndefined();

    expect(
      repoConfigSchema.safeParse({
        ...baseRepoConfigInput,
        defaultModel: {
          runtimeKind: "codex",
          providerId: "openai",
          modelId: "gpt-5",
          speed: "standard",
        },
      }).success,
    ).toBe(false);

    expect(
      repoConfigSchema.safeParse({
        ...baseRepoConfigInput,
        defaultModel: {
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
          speed: "fast",
        },
      }).success,
    ).toBe(false);

    expect(
      repoConfigSchema.safeParse({
        ...baseRepoConfigInput,
        namingModel: {
          runtimeKind: "codex",
          providerId: "openai",
          modelId: "gpt-5",
          speed: "priority",
        },
      }).data?.namingModel,
    ).toEqual({
      runtimeKind: "codex",
      providerId: "openai",
      modelId: "gpt-5",
    });

    expect(
      settingsSnapshotSaveInputSchema.safeParse({
        workspaces: {
          repo: {
            namingModel: {
              type: "set",
              value: {
                runtimeKind: "codex",
                providerId: "openai",
                modelId: "gpt-5",
                speed: { type: "set", value: "priority" },
              },
            },
          },
        },
      }).success,
    ).toBe(false);

    expect(
      settingsSnapshotSaveInputSchema.safeParse({
        workspaces: {
          repo: {
            defaultModel: {
              type: "set",
              value: {
                runtimeKind: "opencode",
                speed: { type: "set", value: "fast" },
              },
            },
          },
        },
      }).success,
    ).toBe(false);
  });
});

describe("Antigravity runtime policy", () => {
  test("gives a stored runtime without a policy the Auto mode", () => {
    expect(
      antigravityRuntimeConfigSchema.parse({ enabled: true, executablePath: "/bin/agy" }),
    ).toEqual({
      enabled: true,
      executablePath: "/bin/agy",
      defaults: { mode: "auto" },
      roleOverrides: {},
    });
    expect(() =>
      antigravityRuntimeConfigSchema.parse({
        enabled: true,
        executablePath: "/bin/agy",
        defaults: { mode: "plan" },
      }),
    ).toThrow();
  });

  test("uses the role override of any role, read-only roles too", () => {
    const config = antigravityRuntimeConfigSchema.parse({
      enabled: true,
      executablePath: "/bin/agy",
      defaults: { mode: "accept-edits" },
      roleOverrides: { build: { mode: "auto" }, qa: { mode: "auto" } },
    });

    expect(resolveAntigravitySessionMode(config, null)).toBe("accept-edits");
    expect(resolveAntigravitySessionMode(config, "build")).toBe("auto");
    expect(resolveAntigravitySessionMode(config, "planner")).toBe("accept-edits");
    // The adapter keeps a read-only role in the native default mode and applies this mode itself.
    expect(resolveAntigravitySessionMode(config, "qa")).toBe("auto");
  });
});

describe("configuredEnabledRuntimeKinds", () => {
  test("includes only runtimes that are enabled with a non-empty executable path", () => {
    const runtimes = structuredClone(DEFAULT_AGENT_RUNTIMES);
    runtimes.opencode = { ...runtimes.opencode, enabled: false, executablePath: "/bin/opencode" };
    runtimes.codex = { ...runtimes.codex, enabled: true, executablePath: "/bin/codex" };
    runtimes.claude = { ...runtimes.claude, enabled: true, executablePath: "   " };
    runtimes.antigravity = { ...runtimes.antigravity, enabled: true, executablePath: "/bin/agy" };

    expect(isRuntimeConfiguredAndEnabled(runtimes, "opencode")).toBe(false);
    expect(isRuntimeConfiguredAndEnabled(runtimes, "codex")).toBe(true);
    expect(isRuntimeConfiguredAndEnabled(runtimes, "claude")).toBe(false);
    expect(isRuntimeConfiguredAndEnabled(runtimes, "antigravity")).toBe(true);
    expect(configuredEnabledRuntimeKinds(runtimes)).toEqual(["codex", "antigravity"]);
  });
});
