import { describe, expect, test } from "bun:test";
import {
  checkoutBinding,
  type AgentRuntimes,
  isRuntimeProfileConfiguredAndEnabled,
  knownRuntimeKindValues,
  type RuntimeKind,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { usagePeriods } from "../../domain/usage/usage-calendar";
import { HostOperationError } from "../../effect/host-errors";
import type {
  UsageIndexPort,
  UsageReadInput,
  UsageSourceLocation,
} from "../../ports/usage-index-port";
import { createTestRuntimeProfileService } from "../../test-support/runtime-profile-test-support";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createUsageReportService } from "./usage-report-service";
import { createTestWorktreeBases } from "../../test-support/worktree-bases";
import { catalogCheckoutOf } from "../../config/server-settings";
import { reportedCheckout } from "../runner-steps/worktrees/worktree-locations";

const stubUsageSources = (profiles: readonly RuntimeProfileSettings[]): UsageSourceLocation[] =>
  profiles.filter(isRuntimeProfileConfiguredAndEnabled).map((profile): UsageSourceLocation => {
    switch (profile.runtimeKind) {
      case "claude":
        return {
          id: profile.id,
          runtimeKind: "claude",
          runtimeProfileNames: [profile.name],
          projectsDirectory: `/history/${profile.id}/projects`,
        };
      case "codex":
        return {
          id: profile.id,
          runtimeKind: "codex",
          runtimeProfileNames: [profile.name],
          sessionDirectories: [`/history/${profile.id}/sessions`],
        };
      case "opencode":
        return {
          id: profile.id,
          runtimeKind: "opencode",
          runtimeProfileNames: [profile.name],
          directory: `/history/${profile.id}`,
          databaseFile: null,
        };
      case "antigravity":
        return {
          id: profile.id,
          runtimeKind: "antigravity",
          runtimeProfileNames: [profile.name],
          conversationsDirectory: `/history/${profile.id}/conversations`,
        };
    }
  });

type WorkspaceFixture = {
  workspaceId: string;
  workspaceName: string;
  repoPath: string;
  worktreeBasePath?: string;
};

/** The catalog entry of a workspace fixture, with its checkout on the test runner. */
const testWorktreeBases = createTestWorktreeBases({
  defaultWorktreeBasePath: (workspaceId) => `/home/u/.odt/worktrees/${workspaceId}`,
  resolveConfiguredPath: (value) => value,
  join: (...parts) => parts.join("/"),
});

const toCatalogRepo = ({ repoPath, worktreeBasePath, ...workspace }: WorkspaceFixture) => ({
  ...workspace,
  checkouts: [
    checkoutBinding(
      catalogCheckoutOf(
        TEST_RUNNER_ID,
        reportedCheckout(testWorktreeBases, workspace.workspaceId, {
          repoPath,
          worktreeBasePath: worktreeBasePath ?? null,
        }),
      )!,
    ),
  ],
});

const ODT_WORKSPACE: WorkspaceFixture = {
  workspaceId: "odt",
  workspaceName: "OpenDucktor",
  repoPath: "/code/odt",
};

const configuredRuntimes = (
  overrides: Partial<Record<RuntimeKind, { enabled: boolean; executablePath: string }>> = {},
): AgentRuntimes => {
  const base = createDefaultGlobalConfig().agentRuntimes;
  for (const kind of knownRuntimeKindValues) {
    const setting = overrides[kind] ?? { enabled: true, executablePath: `/bin/${kind}` };
    base[kind].enabled = setting.enabled;
    base[kind].executablePath = setting.executablePath;
  }
  return base;
};

/** A fake index that answers each read with the range it got and no figures. */
const createHarness = (
  workspaces: WorkspaceFixture[] = [ODT_WORKSPACE],
  tasks: { workspaceId: string; taskId: string; sessionDirectories?: string[] }[] = [],
  agentRuntimes: AgentRuntimes = configuredRuntimes(),
) => {
  const reads: UsageReadInput[] = [];
  const enabledUpdates: (readonly RuntimeKind[])[] = [];
  let workspaceCatalogReads = 0;
  const index: UsageIndexPort = {
    beginReadScope: () => ({
      syncEnabledRuntimes: (runtimes) =>
        Effect.sync(() => {
          enabledUpdates.push([...runtimes]);
        }),
      read: (input) => {
        reads.push(input);
        const range = { start: input.range.start ?? "2026-09-19", end: input.range.end };
        return Effect.succeed({
          resultAtMs: Date.parse("2026-11-21T12:00:00Z"),
          range,
          granularity: "day",
          periodBounds: usagePeriods(range.start, range.end, "day"),
          withoutHistory: [],
          issues: [],
          byRuntime: [],
          periods: [],
          byModel: [],
          byProject: [],
          projects: [],
          pricing: {
            source: "models.dev",
            updatedAtMs: Date.parse("2026-11-21T08:00:00Z"),
            failure: null,
          },
        });
      },
    }),
    resolveSources: (profiles) => Effect.succeed(stubUsageSources(profiles)),
    setEnabledRuntimes: (runtimes) =>
      Effect.sync(() => {
        enabledUpdates.push([...runtimes]);
      }),
    shutdown: () => Effect.void,
  };
  const service = createUsageReportService({
    index,
    runtimeProfileService: createTestRuntimeProfileService({
      readAgentRuntimes: () => agentRuntimes,
    }),
    settingsConfig: {
      readWorkspaceCatalogSnapshot: () => {
        workspaceCatalogReads += 1;
        return Effect.succeed({
          catalogRevision: 1,
          workspaceOrder: [],
          workspaces: workspaces.map(toCatalogRepo),
        });
      },
    },
    worktreeBases: testWorktreeBases,
    taskOwnership: {
      listTaskDirectoriesForWorktreeOwnership: ({ workspaces: sharing }) =>
        Effect.succeed(
          tasks
            .filter((task) =>
              sharing.some((workspace) => workspace.workspaceId === task.workspaceId),
            )
            .map((task) => ({
              workspaceId: task.workspaceId,
              taskId: task.taskId,
              title: task.taskId,
              sessionDirectories: task.sessionDirectories ?? [],
              branchClaims: [],
            })),
        ),
    },
    timeZone: () => "UTC",
    now: () => Date.parse("2026-11-21T12:00:00Z"),
  });
  return { service, reads, enabledUpdates, workspaceCatalogReads: () => workspaceCatalogReads };
};

describe("createUsageReportService", () => {
  test("a shared history stays enabled but only unique sources contribute to a runner report", async () => {
    const { service, reads } = createHarness();
    const sources = await Effect.runPromise(service.listSources());
    const shared = sources.filter((row) => row.runtimeKind === "codex");
    expect(shared).toHaveLength(1);
    const input = {
      range: { start: "2026-11-18", end: "2026-11-21" },
      timeZone: "UTC",
      granularity: "day" as const,
      runtime: null,
    };
    await Effect.runPromise(
      service.read({ ...input, excludeSourceIds: shared.map((row) => row.id) }),
    );
    expect(reads[0]?.enabledSourceIds).toEqual(sources.map((row) => row.id));
    expect(reads[0]?.sourceIds).toEqual(
      sources.filter((row) => row.runtimeKind !== "codex").map((row) => row.id),
    );
    const empty = await Effect.runPromise(
      service.read({ ...input, excludeSourceIds: sources.map((row) => row.id) }),
    );
    expect(reads).toHaveLength(1);
    expect(empty.totals.tokens.processed).toBe(0);
    expect(empty.range).toEqual(input.range);
  });
  test("reads the last 30 days of enabled and configured runtimes in one index read", async () => {
    const { service, reads } = createHarness();
    const report = await Effect.runPromise(
      service.read({ range: { kind: "last_30_days" }, runtime: null }),
    );
    expect(reads).toHaveLength(1);
    expect(reads[0]?.range).toEqual({ start: "2026-10-23", end: "2026-11-21" });
    expect(reads[0]?.runtimes).toEqual(["opencode", "codex", "claude", "antigravity"]);
    expect(reads[0]?.enabledRuntimes).toEqual(["opencode", "codex", "claude", "antigravity"]);
    expect(reads[0]?.workspaces).toEqual([
      {
        workspaceId: "odt",
        name: "OpenDucktor",
        repoPath: "/code/odt",
        roots: ["/code/odt", "/home/u/.odt/worktrees/odt"],
      },
    ]);
    expect(reads[0]?.separateFolders).toEqual([]);
    expect(report.range).toEqual({ start: "2026-10-23", end: "2026-11-21" });
    expect(report.periods).toHaveLength(30);
  });

  test("excludes disabled and unconfigured runtimes from reads and reports", async () => {
    const { service, reads, workspaceCatalogReads } = createHarness(
      [ODT_WORKSPACE],
      [],
      configuredRuntimes({
        opencode: { enabled: false, executablePath: "/bin/opencode" },
        codex: { enabled: true, executablePath: "/bin/codex" },
        claude: { enabled: true, executablePath: "   " },
        antigravity: { enabled: false, executablePath: "" },
      }),
    );
    const sources = await Effect.runPromise(service.listSources());
    expect(sources).toEqual([
      { id: expect.any(String), runtimeKind: "codex", runtimeProfileNames: [expect.any(String)] },
    ]);
    expect(workspaceCatalogReads()).toBe(0);
    expect(reads).toHaveLength(0);
    const report = await Effect.runPromise(
      service.read({ range: { kind: "last_30_days" }, runtime: null }),
    );
    expect(reads).toHaveLength(1);
    expect(reads[0]?.runtimes).toEqual(["codex"]);
    expect(report.sources).toEqual(sources);
    expect(reads[0]?.enabledRuntimes).toEqual(["codex"]);
    expect(report.byRuntime.map((entry) => entry.runtime)).toEqual(["codex"]);
    expect(report.coverage.map((entry) => entry.runtime)).toEqual(["codex"]);
  });

  test("rejects a direct read for a disabled or unconfigured runtime without touching the index", async () => {
    const { service, reads } = createHarness(
      [ODT_WORKSPACE],
      [],
      configuredRuntimes({
        opencode: { enabled: false, executablePath: "/bin/opencode" },
        codex: { enabled: true, executablePath: "/bin/codex" },
        claude: { enabled: true, executablePath: "" },
        antigravity: { enabled: false, executablePath: "" },
      }),
    );
    const disabledError = await Effect.runPromise(
      Effect.flip(
        service.read({
          range: { kind: "last_30_days" },
          runtime: "opencode",
        }),
      ),
    );
    const unconfiguredError = await Effect.runPromise(
      Effect.flip(
        service.read({
          range: { kind: "last_30_days" },
          runtime: "claude",
        }),
      ),
    );
    expect(disabledError._tag).toBe("HostValidationError");
    expect(disabledError.message).toContain("OpenCode is disabled or not configured.");
    expect(unconfiguredError._tag).toBe("HostValidationError");
    expect(unconfiguredError.message).toContain("Claude Code is disabled or not configured.");
    expect(reads).toHaveLength(0);
  });

  test("returns an empty report without calling the index when no runtime is enabled and configured", async () => {
    const { service, reads, enabledUpdates, workspaceCatalogReads } = createHarness(
      [ODT_WORKSPACE],
      [],
      configuredRuntimes({
        opencode: { enabled: false, executablePath: "/bin/opencode" },
        codex: { enabled: false, executablePath: "" },
        claude: { enabled: true, executablePath: "" },
        antigravity: { enabled: false, executablePath: "" },
      }),
    );
    const report = await Effect.runPromise(
      service.read({ range: { kind: "last_7_days" }, runtime: null }),
    );
    expect(reads).toHaveLength(0);
    expect(enabledUpdates).toEqual([[]]);
    expect(workspaceCatalogReads()).toBe(0);
    expect(report.byRuntime).toEqual([]);
    expect(report.coverage).toEqual([]);
    expect(report.totals.sessions).toBe(0);
    expect(report.range).toEqual({ start: "2026-11-15", end: "2026-11-21" });
    expect(report.periods).toHaveLength(7);
  });

  test("gives each workspace only the worktrees of its own tasks in a shared worktree folder", async () => {
    const { service, reads } = createHarness(
      [
        { workspaceId: "a", workspaceName: "A", repoPath: "/code/a", worktreeBasePath: "/shared" },
        { workspaceId: "b", workspaceName: "B", repoPath: "/code/b", worktreeBasePath: "/shared" },
      ],
      [
        { workspaceId: "a", taskId: "task-a", sessionDirectories: ["/shared/custom-a", "/shared"] },
        { workspaceId: "b", taskId: "task-b" },
        // Imported task IDs can repeat across workspaces. Nobody owns that folder.
        { workspaceId: "a", taskId: "same" },
        { workspaceId: "b", taskId: "same" },
      ],
    );
    await Effect.runPromise(service.read({ range: { kind: "last_30_days" }, runtime: null }));
    expect(reads[0]?.workspaces.map((workspace) => workspace.roots)).toEqual([
      ["/code/a", "/shared/task-a", "/shared/custom-a"],
      ["/code/b", "/shared/task-b"],
    ]);
    expect(reads[0]?.separateFolders).toEqual(["/shared", "/shared/same"]);
  });

  test("lets the index start All time at the earliest activity", async () => {
    const { service, reads } = createHarness();
    const report = await Effect.runPromise(
      service.read({ range: { kind: "all_time" }, runtime: "claude" }),
    );
    expect(reads[0]?.range).toEqual({ start: null, end: "2026-11-21" });
    expect(reads[0]?.runtimes).toEqual(["claude"]);
    expect(reads[0]?.enabledRuntimes).toEqual(["opencode", "codex", "claude", "antigravity"]);
    expect(report.range.start).toBe("2026-09-19");
    expect(report.coverage.map((entry) => entry.runtime)).toEqual(["claude"]);
  });

  test("synchronizes enabled runtimes before workspace folders load", async () => {
    const enabledUpdates: (readonly RuntimeKind[])[] = [];
    const service = createUsageReportService({
      index: {
        beginReadScope: () => ({
          syncEnabledRuntimes: (runtimes) =>
            Effect.sync(() => {
              enabledUpdates.push([...runtimes]);
            }),
          read: () => Effect.die("read should not run when workspace catalog fails"),
        }),
        resolveSources: (profiles) => Effect.succeed(stubUsageSources(profiles)),
        setEnabledRuntimes: () => Effect.void,
        shutdown: () => Effect.void,
      },
      runtimeProfileService: createTestRuntimeProfileService({
        readAgentRuntimes: () =>
          configuredRuntimes({
            opencode: { enabled: false, executablePath: "" },
            codex: { enabled: false, executablePath: "" },
            claude: { enabled: true, executablePath: "/bin/claude" },
            antigravity: { enabled: false, executablePath: "" },
          }),
      }),
      settingsConfig: {
        readWorkspaceCatalogSnapshot: () =>
          Effect.fail(
            new HostOperationError({
              operation: "settings.catalog",
              message: "Catalog unavailable.",
            }),
          ),
      },
      worktreeBases: createTestWorktreeBases({
        defaultWorktreeBasePath: (workspaceId) => `/home/u/.odt/worktrees/${workspaceId}`,
        resolveConfiguredPath: (value) => value,
        join: (...parts) => parts.join("/"),
      }),
      taskOwnership: {
        listTaskDirectoriesForWorktreeOwnership: () => Effect.succeed([]),
      },
      timeZone: () => "UTC",
      now: () => Date.parse("2026-11-21T12:00:00Z"),
    });

    const failure = await Effect.runPromise(
      Effect.flip(service.read({ range: { kind: "last_30_days" }, runtime: null })),
    );
    expect(failure.message).toContain("Catalog unavailable.");
    expect(enabledUpdates).toEqual([["claude"]]);
  });
});
