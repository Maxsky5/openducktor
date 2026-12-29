import { describe, expect, test } from "bun:test";
import type { RuntimeProfileSettings, SettingsSnapshot } from "@openducktor/contracts";
import {
  createRepoSettingsConfigFixture,
  createSettingsSnapshotFixture,
  createWorkspaceRecordFixture,
} from "@/test-utils/shared-test-fixtures";
import {
  ensureRuntimeProfiles,
  findDefaultsUsingProfile,
  prepareRuntimeProfilesForSave,
  validateRuntimeProfilesDraft,
} from "./settings-runtime-profiles-model";
import { testWorkspaceRecordCheckouts } from "@openducktor/frontend-core/test-support/runner-fixture";

const makeSnapshot = (
  profiles?: RuntimeProfileSettings[],
  workspaces?: SettingsSnapshot["workspaces"],
): SettingsSnapshot => {
  const base = createSettingsSnapshotFixture();
  return {
    ...base,
    runtimeProfiles: profiles ?? ensureRuntimeProfiles(base),
    workspaces: workspaces ?? base.workspaces,
  };
};

describe("validateRuntimeProfilesDraft", () => {
  test("rejects duplicate profile names case-insensitively within a harness but allows same name across harnesses", () => {
    const baseline = makeSnapshot();
    const claudeDefault = baseline.runtimeProfiles!.find((p) => p.id === "claude")!;
    const codexDefault = baseline.runtimeProfiles!.find((p) => p.id === "codex")!;
    const profiles: RuntimeProfileSettings[] = [
      ...baseline.runtimeProfiles!,
      { ...claudeDefault, id: "claude-work", name: "Work" },
      { ...claudeDefault, id: "claude-work-2", name: "work" },
      { ...codexDefault, id: "codex-work", name: "Work" },
    ];

    const result = validateRuntimeProfilesDraft(profiles, baseline.runtimeProfiles);
    expect(result.firstInvalidKind).toBe("claude");
    expect(result.totalErrorCount).toBe(2);
    expect(result.byProfileId["claude-work"]?.nameError).toBe(
      'Another Claude profile already uses "Work".',
    );
    expect(result.byProfileId["claude-work-2"]?.nameError).toBe(
      'Another Claude profile already uses "work".',
    );
    expect(result.byProfileId["codex-work"]?.errors).toEqual([]);
  });

  test("requires a pending value for new secrets while accepting saved secrets without pending edits", () => {
    const base = makeSnapshot();
    const savedProfiles = base.runtimeProfiles!.map((profile) =>
      profile.id === "claude"
        ? {
            ...profile,
            environment: [{ name: "SAVED_TOKEN", secret: true as const }],
          }
        : profile,
    );
    const draftWithNewSecret = savedProfiles.map((profile) =>
      profile.id === "claude"
        ? {
            ...profile,
            environment: [
              { name: "SAVED_TOKEN", secret: true as const },
              { name: "NEW_TOKEN", secret: true as const },
            ],
          }
        : profile,
    );

    const missingNew = validateRuntimeProfilesDraft(draftWithNewSecret, savedProfiles);
    expect(missingNew.totalErrorCount).toBe(1);
    expect(missingNew.byProfileId.claude?.errors).toEqual([
      'Enter a value for secret variable "NEW_TOKEN" on "Claude".',
    ]);
    expect(missingNew.byProfileId.claude?.environmentRowErrorsByIndex).toEqual({
      1: "Enter a secret value.",
    });
    expect(missingNew.byProfileId.claude?.environmentRowInvalidFieldByIndex).toEqual({
      1: "value",
    });

    const providedNew = validateRuntimeProfilesDraft(
      draftWithNewSecret,
      savedProfiles,
      new Map([["claude", [undefined, { name: "NEW_TOKEN", value: "secret-value" }]]]),
    );
    expect(providedNew.errors).toEqual([]);
    expect(providedNew.totalErrorCount).toBe(0);
  });

  test("propagates structured variable and argument inline errors per row index", () => {
    const baseline = makeSnapshot();
    const draft = baseline.runtimeProfiles!.map((profile) =>
      profile.id === "claude"
        ? {
            ...profile,
            environment: [
              { name: "", secret: false as const, value: "" },
              { name: "CLAUDE_CONFIG_DIR", secret: false as const, value: "/tmp/c" },
              { name: "1BAD", secret: false as const, value: "x" },
            ],
            arguments: ["", "--permission-mode", "bypassPermissions"],
          }
        : profile,
    );
    const result = validateRuntimeProfilesDraft(draft, baseline.runtimeProfiles);
    expect(result.firstInvalidKind).toBe("claude");
    expect(result.totalErrorCount).toBe(3);
    expect(result.byProfileId.claude?.environmentRowErrorsByIndex).toEqual({
      1: 'Cannot set "CLAUDE_CONFIG_DIR" as an environment variable. Use the login folder field instead.',
      2: "Variable names must start with a letter or _ and contain only letters, digits, and _.",
    });
    expect(result.byProfileId.claude?.argumentRowErrorsByIndex).toEqual({
      1: 'Cannot use blocked launch option "--permission-mode".',
    });
  });

  test("highlights both conflicting rows inline for duplicate variable names while counting one summary error", () => {
    const baseline = makeSnapshot();
    const draft = baseline.runtimeProfiles!.map((profile) =>
      profile.id === "claude"
        ? {
            ...profile,
            environment: [
              { name: "API_TOKEN", secret: true as const },
              { name: "api_token", secret: false as const, value: "plain" },
            ],
          }
        : profile,
    );
    const result = validateRuntimeProfilesDraft(
      draft,
      baseline.runtimeProfiles,
      new Map([["claude", [{ name: "API_TOKEN", value: "secret" }]]]),
    );
    expect(result.totalErrorCount).toBe(1);
    expect(result.byProfileId.claude?.environmentRowErrorsByIndex).toEqual({
      0: 'Variable "api_token" is already defined on this profile.',
      1: 'Variable "api_token" is already defined on this profile.',
    });
  });

  test("ignores untouched blank rows during validation and strips them on save", () => {
    const baseline = makeSnapshot();
    const draft = baseline.runtimeProfiles!.map((profile) =>
      profile.id === "claude"
        ? {
            ...profile,
            environment: [
              { name: "", secret: false as const, value: "" },
              { name: "WORK_FLAG", secret: false as const, value: "1" },
              { name: "", secret: true as const },
            ],
            arguments: ["", "--chrome", "   "],
          }
        : profile,
    );

    const validation = validateRuntimeProfilesDraft(draft, baseline.runtimeProfiles);
    expect(validation.errors).toEqual([]);
    expect(validation.totalErrorCount).toBe(0);

    const prepared = prepareRuntimeProfilesForSave(draft);
    const claude = prepared.find((profile) => profile.id === "claude")!;
    expect(claude.environment).toEqual([{ name: "WORK_FLAG", secret: false, value: "1" }]);
    expect(claude.arguments).toEqual(["--chrome"]);
  });

  test("flags an ordinary variable that has a value without a name or a name without a value", () => {
    const baseline = makeSnapshot();
    const draft = baseline.runtimeProfiles!.map((profile) =>
      profile.id === "claude"
        ? {
            ...profile,
            environment: [
              { name: "", secret: false as const, value: "orphan-value" },
              { name: "EMPTY_VAR", secret: false as const, value: "" },
            ],
          }
        : profile,
    );

    const validation = validateRuntimeProfilesDraft(draft, baseline.runtimeProfiles);
    expect(validation.totalErrorCount).toBe(2);
    expect(validation.byProfileId.claude?.errors).toEqual([
      "Enter a variable name.",
      'Enter a value for environment variable "EMPTY_VAR" on "Claude".',
    ]);
    expect(validation.byProfileId.claude?.environmentRowErrorsByIndex).toEqual({
      0: "Enter a variable name.",
      1: "Enter a value.",
    });
    expect(validation.byProfileId.claude?.environmentRowInvalidFieldByIndex).toEqual({
      0: "name",
      1: "value",
    });
  });

  test("rejects an empty pending secret value for a new secret", () => {
    const baseline = makeSnapshot();
    const draft = baseline.runtimeProfiles!.map((profile) =>
      profile.id === "claude"
        ? {
            ...profile,
            environment: [{ name: "EMPTY_SECRET", secret: true as const }],
          }
        : profile,
    );

    const validation = validateRuntimeProfilesDraft(
      draft,
      baseline.runtimeProfiles,
      new Map([["claude", [{ name: "EMPTY_SECRET", value: "" }]]]),
    );
    expect(validation.byProfileId.claude?.errors).toEqual([
      'Enter a value for secret variable "EMPTY_SECRET" on "Claude".',
    ]);
    expect(validation.byProfileId.claude?.environmentRowErrorsByIndex).toEqual({
      0: "Enter a secret value.",
    });
  });

  test("defers missing-value errors on the actively edited row while still flagging invalid names", () => {
    const baseline = makeSnapshot();
    const draft = baseline.runtimeProfiles!.map((profile) =>
      profile.id === "claude"
        ? {
            ...profile,
            environment: [{ name: "MY_VAR", secret: false as const, value: "" }],
          }
        : profile,
    );

    const deferred = validateRuntimeProfilesDraft(draft, baseline.runtimeProfiles, new Map(), {
      deferIncompleteRow: { profileId: "claude", index: 0 },
    });
    expect(deferred.errors).toEqual([]);
    expect(deferred.totalErrorCount).toBe(0);
    expect(deferred.byProfileId.claude?.environmentRowErrorsByIndex).toEqual({});

    const invalidNameDraft = baseline.runtimeProfiles!.map((profile) =>
      profile.id === "claude"
        ? {
            ...profile,
            environment: [{ name: "ODT_RESERVED", secret: false as const, value: "" }],
          }
        : profile,
    );
    const invalidNameResult = validateRuntimeProfilesDraft(
      invalidNameDraft,
      baseline.runtimeProfiles,
      new Map(),
      { deferIncompleteRow: { profileId: "claude", index: 0 } },
    );
    expect(invalidNameResult.totalErrorCount).toBe(1);
    expect(invalidNameResult.byProfileId.claude?.environmentRowErrorsByIndex).toEqual({
      0: 'Cannot set reserved environment variable "ODT_RESERVED".',
    });
  });
});

describe("findDefaultsUsingProfile", () => {
  test("lists default model, naming model, and role defaults matching a profile across workspaces", () => {
    const repoConfig = {
      ...createRepoSettingsConfigFixture("ws-1", "/tmp/alpha"),
      workspaceName: "Alpha",
      defaultModel: {
        runtimeKind: "claude" as const,
        runtimeProfileId: "claude-work",
        providerId: "anthropic",
        modelId: "claude-sonnet-4-6",
      },
      namingModel: {
        runtimeKind: "claude" as const,
        providerId: "anthropic",
        modelId: "claude-haiku-4-5",
      },
      agentDefaults: {
        build: {
          runtimeKind: "claude" as const,
          runtimeProfileId: "claude-work",
          providerId: "anthropic",
          modelId: "claude-opus-4-6",
        },
        spec: {
          runtimeKind: "codex" as const,
          providerId: "openai",
          modelId: "gpt-5",
        },
      },
    };
    const snapshot = makeSnapshot(undefined, { "ws-1": repoConfig });
    const workspaces = [
      createWorkspaceRecordFixture({
        workspaceId: "ws-1",
        workspaceName: "Alpha",
        checkouts: testWorkspaceRecordCheckouts("/tmp/alpha"),
      }),
    ];

    expect(findDefaultsUsingProfile(snapshot, workspaces, "claude-work")).toEqual([
      { workspaceId: "ws-1", workspaceName: "Alpha", scope: "Default model" },
      { workspaceId: "ws-1", workspaceName: "Alpha", scope: "build role default" },
    ]);
    expect(findDefaultsUsingProfile(snapshot, workspaces, "claude")).toEqual([
      { workspaceId: "ws-1", workspaceName: "Alpha", scope: "Naming model" },
    ]);
  });
});
