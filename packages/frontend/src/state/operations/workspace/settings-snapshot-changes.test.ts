import { describe, expect, test } from "bun:test";
import { DEFAULT_AGENT_RUNTIMES } from "@openducktor/contracts";
import {
  createGitProviderConfigFixture,
  createRepoSettingsConfigFixture,
  createSettingsSnapshotFixture,
} from "@/test-utils/shared-test-fixtures";
import { diffSettingsSnapshots } from "./settings-snapshot-changes";

const createSnapshot = (
  workspaces: Record<string, ReturnType<typeof createRepoSettingsConfigFixture>>,
  overrides: Parameters<typeof createSettingsSnapshotFixture>[0] = {},
) => createSettingsSnapshotFixture({ workspaces, ...overrides });

describe("diffSettingsSnapshots", () => {
  test("detects role changes but ignores equal cloned roles", () => {
    const role = { id: "reviewer", name: "Reviewer", systemPrompt: "Review the code." };
    const empty = createSnapshot({});
    const withRole = createSnapshot({}, { customAgentRoles: [role] });
    const edited = createSnapshot({}, { customAgentRoles: [{ ...role, name: "Code reviewer" }] });

    expect(diffSettingsSnapshots(empty, withRole).customAgentRolesChanged).toBe(true);
    expect(diffSettingsSnapshots(withRole, edited).customAgentRolesChanged).toBe(true);
    expect(diffSettingsSnapshots(withRole, empty).customAgentRolesChanged).toBe(true);
    expect(diffSettingsSnapshots(withRole, structuredClone(withRole)).customAgentRolesChanged).toBe(
      false,
    );
  });

  test("reports every repository when the previous snapshot is missing", () => {
    const changes = diffSettingsSnapshots(
      undefined,
      createSnapshot({
        "repo-a": createRepoSettingsConfigFixture("repo-a", "/repo-a"),
        "repo-b": createRepoSettingsConfigFixture("repo-b", "/repo-b"),
      }),
    );

    expect(changes).toEqual({
      workspacesChanged: true,
      agentRuntimesChanged: true,
      usageRuntimesChanged: true,
      customAgentRolesChanged: true,
      kanbanDoneVisibleDaysChanged: false,
      changedGitProviderWorkspaces: [
        { workspaceId: "repo-a", repoPath: "/repo-a" },
        { workspaceId: "repo-b", repoPath: "/repo-b" },
      ],
    });
  });

  test("reports no changes for identical snapshots", () => {
    const workspaces = {
      "repo-a": createRepoSettingsConfigFixture("repo-a", "/repo-a"),
      "repo-b": createRepoSettingsConfigFixture(
        "repo-b",
        "/repo-b",
        createGitProviderConfigFixture({ name: "repo-b" }),
      ),
    };

    expect(diffSettingsSnapshots(createSnapshot(workspaces), createSnapshot(workspaces))).toEqual({
      workspacesChanged: false,
      agentRuntimesChanged: false,
      usageRuntimesChanged: false,
      customAgentRolesChanged: false,
      kanbanDoneVisibleDaysChanged: false,
      changedGitProviderWorkspaces: [],
    });
  });

  test("reports only the changed provider when two workspace IDs share a path", () => {
    const changes = diffSettingsSnapshots(
      createSnapshot({
        "repo-a": createRepoSettingsConfigFixture("repo-a", "/same"),
        "repo-b": createRepoSettingsConfigFixture(
          "repo-b",
          "/same",
          createGitProviderConfigFixture({ name: "repo-b" }),
        ),
      }),
      createSnapshot({
        "repo-a": createRepoSettingsConfigFixture("repo-a", "/same"),
        "repo-b": createRepoSettingsConfigFixture(
          "repo-b",
          "/same",
          createGitProviderConfigFixture({ name: "renamed" }),
        ),
      }),
    );

    expect(changes.workspacesChanged).toBe(true);
    expect(changes.changedGitProviderWorkspaces).toEqual([
      { workspaceId: "repo-b", repoPath: "/same" },
    ]);
  });

  test("reports a workspace change that does not touch the git provider", () => {
    const changes = diffSettingsSnapshots(
      createSnapshot({ "repo-a": createRepoSettingsConfigFixture("repo-a", "/repo-a") }),
      createSnapshot({
        "repo-a": {
          ...createRepoSettingsConfigFixture("repo-a", "/repo-a"),
          actions: {
            items: [
              {
                id: "test",
                icon: "test",
                name: "Test",
                command: "bun test",
                runOnWorktreeCreate: false,
                waitBeforeAgentStart: false,
              },
            ],
            defaultActionId: "test",
          },
        },
      }),
    );

    expect(changes.workspacesChanged).toBe(true);
    expect(changes.changedGitProviderWorkspaces).toEqual([]);
  });

  test("reports a repository whose provider was removed", () => {
    const changes = diffSettingsSnapshots(
      createSnapshot({
        "repo-a": createRepoSettingsConfigFixture(
          "repo-a",
          "/repo-a",
          createGitProviderConfigFixture(),
        ),
      }),
      createSnapshot({ "repo-a": createRepoSettingsConfigFixture("repo-a", "/repo-a") }),
    );

    expect(changes.changedGitProviderWorkspaces).toEqual([
      { workspaceId: "repo-a", repoPath: "/repo-a" },
    ]);
  });

  test("reports a repository whose provider was disabled", () => {
    const changes = diffSettingsSnapshots(
      createSnapshot({
        "repo-a": createRepoSettingsConfigFixture(
          "repo-a",
          "/repo-a",
          createGitProviderConfigFixture(),
        ),
      }),
      createSnapshot({
        "repo-a": createRepoSettingsConfigFixture(
          "repo-a",
          "/repo-a",
          createGitProviderConfigFixture({ enabled: false }),
        ),
      }),
    );

    expect(changes.changedGitProviderWorkspaces).toEqual([
      { workspaceId: "repo-a", repoPath: "/repo-a" },
    ]);
  });

  test("reports both paths when a repository path changes", () => {
    const changes = diffSettingsSnapshots(
      createSnapshot({ "repo-a": createRepoSettingsConfigFixture("repo-a", "/repo-a") }),
      createSnapshot({ "repo-a": createRepoSettingsConfigFixture("repo-a", "/repo-moved") }),
    );

    expect(changes.changedGitProviderWorkspaces).toEqual([
      { workspaceId: "repo-a", repoPath: "/repo-moved" },
      { workspaceId: "repo-a", repoPath: "/repo-a" },
    ]);
  });

  test("reports a repository added after the previous snapshot", () => {
    const changes = diffSettingsSnapshots(
      createSnapshot({}),
      createSnapshot({ "repo-a": createRepoSettingsConfigFixture("repo-a", "/repo-a") }),
    );

    expect(changes.changedGitProviderWorkspaces).toEqual([
      { workspaceId: "repo-a", repoPath: "/repo-a" },
    ]);
  });

  test("reports changed agent runtimes and kanban retention", () => {
    const nextRuntimes = structuredClone(DEFAULT_AGENT_RUNTIMES);
    nextRuntimes.codex.enabled = true;
    nextRuntimes.codex.executablePath = "/bin/codex";
    const changes = diffSettingsSnapshots(
      createSnapshot({}, { kanban: { doneVisibleDays: 1 } }),
      createSnapshot({}, { agentRuntimes: nextRuntimes, kanban: { doneVisibleDays: 7 } }),
    );

    expect(changes.agentRuntimesChanged).toBe(true);
    expect(changes.usageRuntimesChanged).toBe(true);
    expect(changes.kanbanDoneVisibleDaysChanged).toBe(true);
    expect(changes.changedGitProviderWorkspaces).toEqual([]);
  });

  test("reports a defaults-only agent runtime change without invalidating usage runtimes", () => {
    const nextRuntimes = structuredClone(DEFAULT_AGENT_RUNTIMES);
    nextRuntimes.codex.defaults.commandNetworkAccess =
      !nextRuntimes.codex.defaults.commandNetworkAccess;
    const changes = diffSettingsSnapshots(
      createSnapshot({}),
      createSnapshot({}, { agentRuntimes: nextRuntimes }),
    );

    expect(changes.agentRuntimesChanged).toBe(true);
    expect(changes.usageRuntimesChanged).toBe(false);
    expect(changes.workspacesChanged).toBe(false);
  });
});
