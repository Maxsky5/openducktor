import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckout,
  testWorkspaceRecordCheckouts,
} from "../test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import {
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  type HostMcpBridgeStatus,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type WorkspaceRecord,
  checkoutBinding,
} from "@openducktor/contracts";
import {
  createHostMcpBridgeStatusFixture,
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
  createObservedCheckFixture,
  createTaskStoreCheckFixture,
} from "../test-support/shared-test-fixtures";
import {
  type BuildDiagnosticsPanelModelInput,
  buildDiagnosticsPanelModel,
  type DiagnosticsCheckModel,
  type DiagnosticsPanelModel,
} from "./diagnostics-panel-model";
import { UNUSED_NO_PROJECT_WORKSPACE } from "../workspaces/workspace-functions";
import { NO_WORKSPACE_MESSAGE } from "./diagnostics-workspace-model";

const withWorktreeBasePath = (worktreeBasePath: string | null): WorkspaceRecord["checkouts"] => [
  checkoutBinding({
    ...testWorkspaceRecordCheckout("/repo-a"),
    configuredWorktreeBasePath: worktreeBasePath,
    defaultWorktreeBasePath: worktreeBasePath,
    effectiveWorktreeBasePath: worktreeBasePath,
  }),
];

const createWorkspace = (overrides: Partial<WorkspaceRecord> = {}): WorkspaceRecord => ({
  workspaceId: "workspace-a",
  workspaceName: "Repo A",
  abbreviation: null,
  tileColor: null,
  isActive: true,
  checkouts: withWorktreeBasePath("/worktrees"),
  ...overrides,
});

const GIT_CHECK = {
  ok: true,
  executablePath: "/bin/git",
  version: "git version 2.50.1",
  error: null,
};

const BRIDGE_FAILURE =
  "The OpenDucktor MCP host bridge did not start: Port in use. Fix the cause, then restart OpenDucktor.";

/** Host status whose snapshot carries the given MCP bridge status. */
const withMcpBridge = (
  mcpBridge: HostMcpBridgeStatus,
  overrides: Parameters<typeof createHostRuntimeStatusContextValue>[0] = {},
) => {
  const value = createHostRuntimeStatusContextValue(overrides);
  return value.snapshot === null ? value : { ...value, snapshot: { ...value.snapshot, mcpBridge } };
};

const createInput = (
  overrides: Partial<BuildDiagnosticsPanelModelInput> = {},
): BuildDiagnosticsPanelModelInput => ({
  connectionLive: true,
  runtimeDefinitions: [
    OPENCODE_RUNTIME_DESCRIPTOR,
    CODEX_RUNTIME_DESCRIPTOR,
    CLAUDE_RUNTIME_DESCRIPTOR,
  ],
  isLoadingRuntimeDefinitions: false,
  runtimeDefinitionsError: null,
  runtimeStatus: createHostRuntimeStatusContextValue(),
  pathCheck: createObservedCheckFixture({ data: { ok: true, error: null } }),
  gitCheck: createObservedCheckFixture({ data: GIT_CHECK }),
  workspace: createWorkspace(),
  checksWorkspaceId: "workspace-a",
  taskStoreCheck: createObservedCheckFixture({ data: createTaskStoreCheckFixture() }),
  ...overrides,
});

const failedStatus = (kind: "opencode" | "codex" | "claude", enabled = true) =>
  createHostRuntimeStatusFixture({
    kind,
    enabled,
    state: "error",
    failure: {
      trigger: "host_startup",
      phase: "start",
      message: `${kind} failed to start.`,
      nextAction: "Fix the executable path in Settings.",
      occurredAt: "2026-02-22T08:00:00.000Z",
    },
  });

const hostCheck = (model: DiagnosticsPanelModel, key: string): DiagnosticsCheckModel => {
  const check = model.host.tools.find((candidate) => candidate.key === key);
  if (!check) throw new Error(`Missing host check ${key}.`);
  return check;
};

const workspaceCheck = (model: DiagnosticsPanelModel, key: string): DiagnosticsCheckModel => {
  if (model.workspace.kind !== "selected") throw new Error("Expected a selected workspace.");
  const check = model.workspace.checks.find((candidate) => candidate.key === key);
  if (!check) throw new Error(`Missing workspace check ${key}.`);
  return check;
};

const issueMessages = (model: DiagnosticsPanelModel): string[] =>
  model.overview.issues.map((issue) => issue.message);

describe("buildDiagnosticsPanelModel", () => {
  test("a missing runner requires setup and leaves the server checks available", () => {
    const reason = "Register a runner under Runners to start work.";
    const model = buildDiagnosticsPanelModel(
      createInput({
        runner: { runnerId: null, isPending: false, reason },
        runtimeStatus: createHostRuntimeStatusContextValue({ readError: reason }),
      }),
    );
    expect(model.hasHostBlockingFailure).toBe(false);
    expect(model.summaryState.tone).toBe("setup");
    expect(model.overview.description).toBe(reason);
    expect(model.runnerAvailable).toBe(false);
    expect(workspaceCheck(model, "task-store").status.health).toBe("ok");
  });
  test("lists every supported runtime kind in a stable order, including disabled kinds", () => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        runtimeStatus: createHostRuntimeStatusContextValue({
          statusByKind: {
            claude: createHostRuntimeStatusFixture({ kind: "claude" }),
            codex: createHostRuntimeStatusFixture({
              kind: "codex",
              enabled: false,
              state: "disabled",
              runtimeId: null,
            }),
            opencode: createHostRuntimeStatusFixture({ kind: "opencode", version: null }),
          },
        }),
      }),
    );

    expect(model.host.runtimes.entries.map((entry) => entry.kind)).toEqual([
      "opencode",
      "codex",
      "claude",
      "antigravity",
    ]);
    const [opencode, codex] = model.host.runtimes.entries;
    expect(opencode?.status).toEqual({ health: "ok", label: "Ready" });
    expect(opencode?.action).toEqual({ type: "restart", label: "Restart" });
    expect(codex?.status.label).toBe("Disabled");
    expect(codex?.action).toEqual({ type: "open_settings" });
    expect(model.hasHostBlockingFailure).toBe(false);
    expect(model.summaryState).toEqual({ label: "Healthy", tone: "healthy" });
  });

  test("offers restart for a failed kind and retry apply for a saved disable that did not stop", () => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        runtimeStatus: createHostRuntimeStatusContextValue({
          statusByKind: {
            opencode: failedStatus("opencode"),
            codex: failedStatus("codex", false),
            claude: createHostRuntimeStatusFixture({ kind: "claude" }),
          },
        }),
      }),
    );

    const [opencode, codex] = model.host.runtimes.entries;
    expect(opencode?.action).toEqual({ type: "restart", label: "Restart" });
    expect(opencode?.failure).toEqual({
      message: "opencode failed to start.",
      nextAction: "Fix the executable path in Settings.",
    });
    expect(codex?.action).toEqual({ type: "restart", label: "Retry apply" });
    expect(model.hasHostBlockingFailure).toBe(true);
    expect(model.summaryState.label).toBe("Critical issue");
    // The row shows the full cause. The overview lists a short issue for each runtime.
    expect(model.overview).toEqual({
      tone: "critical",
      title: "2 issues need attention",
      description: "Fix these issues so agent sessions can run.",
      issues: [
        { scope: "host", message: "The OpenCode runtime could not start." },
        { scope: "host", message: "The Codex runtime could not start." },
      ],
    });
  });

  test("shows the effective executable only when it differs from the configured one", () => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        runtimeStatus: createHostRuntimeStatusContextValue({
          statusByKind: {
            opencode: createHostRuntimeStatusFixture({
              kind: "opencode",
              configuredExecutablePath: "opencode",
              effectiveExecutablePath: "/usr/local/bin/opencode",
              version: "1.18.34",
            }),
          },
        }),
      }),
    );

    expect(model.host.runtimes.entries[0]).toMatchObject({
      executablePath: "opencode",
      effectiveExecutablePath: "/usr/local/bin/opencode",
      version: "1.18.34",
    });

    const samePath = buildDiagnosticsPanelModel(
      createInput({
        runtimeStatus: createHostRuntimeStatusContextValue({
          statusByKind: {
            opencode: createHostRuntimeStatusFixture({
              kind: "opencode",
              configuredExecutablePath: "/usr/local/bin/opencode",
              effectiveExecutablePath: "/usr/local/bin/opencode",
            }),
          },
        }),
      }),
    );
    expect(samePath.host.runtimes.entries[0]?.effectiveExecutablePath).toBeNull();
  });

  test("marks runtime state as not current when live updates stopped", () => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        runtimeStatus: createHostRuntimeStatusContextValue({
          isCurrent: false,
          streamError: "Connection lost.",
        }),
      }),
    );

    expect(model.host.runtimes.notice).toBe(
      "Live runtime updates stopped: Connection lost. These states can be out of date. Select Refresh to read them again.",
    );
    expect(model.hasHostBlockingFailure).toBe(true);
  });

  test("keeps host checks without a workspace and shows the workspace message", () => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        workspace: null,
        checksWorkspaceId: null,
        taskStoreCheck: createObservedCheckFixture(),
      }),
    );

    expect(model.workspace).toEqual({ kind: "none", emptyMessage: NO_WORKSPACE_MESSAGE });
    expect(model.host.runtimes.entries).toHaveLength(4);
    expect(model.summaryState.label).toBe("Healthy");
  });

  test("No project shows no repository setup and no task store check", () => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        workspace: UNUSED_NO_PROJECT_WORKSPACE,
        checksWorkspaceId: UNUSED_NO_PROJECT_WORKSPACE.workspaceId,
        taskStoreCheck: createObservedCheckFixture({ error: "No task board" }),
      }),
    );
    expect(model.workspace).toEqual({
      kind: "selected",
      name: "No project",
      path: null,
      checks: [],
    });
    expect(model.overview.issues).toEqual([]);
  });

  test("does not let a workspace switch clear a host failure", () => {
    const runtimeStatus = createHostRuntimeStatusContextValue({
      statusByKind: { opencode: failedStatus("opencode") },
    });
    const model = buildDiagnosticsPanelModel(
      createInput({
        runtimeStatus,
        workspace: createWorkspace({
          workspaceId: "workspace-b",
          checkouts: testWorkspaceRecordCheckouts("/repo-b"),
        }),
        checksWorkspaceId: "workspace-b",
      }),
    );

    expect(model.hasHostBlockingFailure).toBe(true);
    expect(model.hasWorkspaceBlockingFailure).toBe(false);
    expect(model.summaryState.label).toBe("Critical issue");
  });

  test("never shows another workspace's checks under the selected workspace label", () => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        workspace: createWorkspace({
          workspaceId: "workspace-b",
          workspaceName: "Repo B",
          checkouts: testWorkspaceRecordCheckouts("/repo-b"),
        }),
        checksWorkspaceId: "workspace-a",
      }),
    );

    if (model.workspace.kind !== "selected") throw new Error("Expected a selected workspace.");
    expect(model.workspace.name).toBe("Repo B");
    expect(workspaceCheck(model, "task-store").status.label).toBe("Checking");
    expect(model.summaryState.label).toBe("Checking...");
    expect(model.overview.tone).toBe("checking");
  });

  test("runtime and settings failures leave PATH and Git rows healthy", () => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        runtimeDefinitionsError: "Settings could not be read.",
        runtimeStatus: createHostRuntimeStatusContextValue({
          statusByKind: { opencode: failedStatus("opencode") },
        }),
      }),
    );
    expect(hostCheck(model, "path").status).toEqual({ health: "ok", label: "Available" });
    expect(hostCheck(model, "git").status).toEqual({ health: "ok", label: "Available" });
    expect(hostCheck(model, "git").errors).toEqual([]);
    expect(model.host.runtimes.entries[0]?.version).toBeNull();
  });

  test("a PATH failure does not change the Git result", () => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        pathCheck: createObservedCheckFixture({
          data: { ok: false, error: "Shell startup failed." },
        }),
      }),
    );
    expect(hostCheck(model, "path").errors).toEqual(["Shell startup failed."]);
    expect(hostCheck(model, "git").status.health).toBe("ok");
    expect(hostCheck(model, "git").errors).toEqual([]);
  });

  test("shows failed Git and task-store reads with their earlier results", () => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        gitCheck: {
          data: GIT_CHECK,
          error: "Git read failed.",
          failureKind: "error",
          observedAt: "2026-02-22T07:00:00.000Z",
        },
        taskStoreCheck: {
          data: createTaskStoreCheckFixture(),
          error: "Task store check failed.",
          failureKind: "error",
          observedAt: "2026-02-22T07:30:00.000Z",
        },
      }),
    );

    const git = hostCheck(model, "git");
    expect(git.status).toEqual({ health: "failed", label: "Check unavailable" });
    expect(git.errors).toEqual([
      "Git check could not be read: Git read failed. Select Refresh to try again.",
    ]);
    expect(git.notice).toStartWith("Showing the result from ");
    expect(git.notice).toEndWith(". It may be out of date.");
    expect(git.value).toBe("2.50.1");

    const taskStore = workspaceCheck(model, "task-store");
    expect(taskStore.status).toEqual({ health: "failed", label: "Check unavailable" });
    expect(taskStore.errors).toEqual([
      "Task store check could not be read: Task store check failed. Select Refresh to try again.",
    ]);
    expect(taskStore.notice).toEndWith(". It may be out of date.");
    // Each notice names the time of its own check.
    expect(taskStore.notice).not.toBe(git.notice);
    expect(taskStore.details.map((detail) => detail.label)).toEqual(["Database"]);

    expect(issueMessages(model)).toEqual([...git.errors, ...taskStore.errors]);
    expect(model.hasHostBlockingFailure).toBe(true);
    expect(model.hasWorkspaceBlockingFailure).toBe(true);
    expect(model.summaryState.label).toBe("Critical issue");
  });

  test("shows no earlier result when a failed check was never observed", () => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        gitCheck: {
          data: null,
          error: "Timed out.",
          failureKind: "timeout",
          observedAt: null,
        },
      }),
    );

    const git = hostCheck(model, "git");
    expect(git.status).toEqual({ health: "failed", label: "Timed out" });
    expect(git.value).toBeNull();
    expect(git.notice).toBeNull();
    expect(model.hasHostBlockingFailure).toBe(true);
  });

  test("shows the address of a ready MCP bridge", () => {
    const model = buildDiagnosticsPanelModel(createInput());

    const mcpBridge = hostCheck(model, "mcp-bridge");
    expect(mcpBridge.status).toEqual({ health: "ok", label: "Ready" });
    expect(mcpBridge.details).toEqual([
      { label: "Address", value: "http://127.0.0.1:4000", isPath: true },
    ]);
    expect(mcpBridge.errors).toEqual([]);
  });

  test("shows a starting MCP bridge as work in progress, not as an issue", () => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        runtimeStatus: withMcpBridge(
          createHostMcpBridgeStatusFixture({ state: "starting", hostUrl: null, revision: 0 }),
        ),
      }),
    );

    expect(hostCheck(model, "mcp-bridge").status).toEqual({ health: "busy", label: "Starting" });
    expect(issueMessages(model)).toEqual([]);
    expect(model.isSummaryChecking).toBe(true);
    expect(model.summaryState.label).toBe("Checking...");
  });

  test("shows a failed MCP bridge start as a critical host issue", () => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        runtimeStatus: withMcpBridge(
          createHostMcpBridgeStatusFixture({
            state: "failed",
            hostUrl: null,
            failure: BRIDGE_FAILURE,
          }),
        ),
      }),
    );

    const mcpBridge = hostCheck(model, "mcp-bridge");
    expect(mcpBridge.status).toEqual({ health: "failed", label: "Error" });
    expect(mcpBridge.errors).toEqual([BRIDGE_FAILURE]);
    expect(mcpBridge.details).toEqual([]);
    expect(issueMessages(model)).toEqual([BRIDGE_FAILURE]);
    expect(model.hasHostBlockingFailure).toBe(true);
    expect(model.hasWorkspaceBlockingFailure).toBe(false);
    expect(model.summaryState.label).toBe("Critical issue");
  });

  test("puts a critical issue ahead of a check in progress", () => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        runtimeStatus: withMcpBridge(
          createHostMcpBridgeStatusFixture({
            state: "failed",
            hostUrl: null,
            failure: BRIDGE_FAILURE,
          }),
          { isLoading: true, isCurrent: false },
        ),
      }),
    );

    expect(model.isSummaryChecking).toBe(true);
    expect(model.summaryState).toEqual({ label: "Critical issue", tone: "critical" });
    expect(model.overview.tone).toBe("critical");
  });

  test("puts setup warnings after loading", () => {
    const warningModel = buildDiagnosticsPanelModel(
      createInput({
        workspace: createWorkspace({ checkouts: withWorktreeBasePath(null) }),
      }),
    );
    expect(warningModel.summaryState).toEqual({ label: "Setup needed", tone: "setup" });
    expect(warningModel.overview).toMatchObject({
      tone: "warning",
      title: "Workspace setup needed",
    });

    const loadingModel = buildDiagnosticsPanelModel(
      createInput({
        workspace: createWorkspace({ checkouts: withWorktreeBasePath(null) }),
        runtimeStatus: createHostRuntimeStatusContextValue({ isLoading: true, isCurrent: false }),
      }),
    );
    expect(loadingModel.summaryState).toEqual({ label: "Checking...", tone: "checking" });
  });

  const onStudio = (checkout: WorkspaceRecord["checkouts"][number]["checkout"]) => [
    { runnerId: crypto.randomUUID(), checkout },
  ];

  test("needs no setup when the workspace works on another runner than the shown one", () => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        runner: { runnerId: TEST_RUNNER_ID, reason: null, isPending: false },
        workspace: createWorkspace({
          checkouts: onStudio(withWorktreeBasePath("/worktrees")[0]!.checkout),
        }),
      }),
    );
    expect(model.summaryState.label).toBe("Healthy");
    expect(model.runnerAvailable).toBe(true);
    expect(model.workspace).toMatchObject({ path: null });
    expect(workspaceCheck(model, "repository-setup")).toMatchObject({
      status: { health: "neutral", label: "Not linked" },
      notice: "This workspace uses another runner.",
      errors: [],
    });
  });

  test.each([
    ["has no runner", [], /set up this repository/],
    ["cannot use its only runner", onStudio(null), /not ready on its runner/],
    [
      "lost its folder on the shown runner",
      [{ runnerId: TEST_RUNNER_ID, checkout: null }, ...onStudio(null)],
      /folder is unavailable on this runner/,
    ],
  ])("needs setup when the workspace %s", (_, checkouts, message) => {
    const model = buildDiagnosticsPanelModel(
      createInput({
        runner: { runnerId: TEST_RUNNER_ID, reason: null, isPending: false },
        workspace: createWorkspace({ checkouts }),
      }),
    );
    expect(model.summaryState.label).toBe("Setup needed");
    expect(model.overview.description).toMatch(message);
  });

  test("summarizes a healthy host with and without a workspace", () => {
    const withWorkspace = buildDiagnosticsPanelModel(
      createInput({
        runtimeStatus: createHostRuntimeStatusContextValue({
          statusByKind: {
            opencode: createHostRuntimeStatusFixture({ kind: "opencode" }),
            codex: createHostRuntimeStatusFixture({ kind: "codex" }),
          },
        }),
      }),
    );
    expect(withWorkspace.overview).toEqual({
      tone: "healthy",
      title: "Everything is working",
      description: "2 runtimes are ready. The workspace checks passed.",
      issues: [],
    });

    const withoutWorkspace = buildDiagnosticsPanelModel(
      createInput({
        workspace: null,
        checksWorkspaceId: null,
        runtimeStatus: createHostRuntimeStatusContextValue({
          statusByKind: { claude: createHostRuntimeStatusFixture({ kind: "claude" }) },
        }),
      }),
    );
    expect(withoutWorkspace.overview.description).toBe("1 runtime is ready.");
  });
});

describe("buildDiagnosticsPanelModel without a live connection", () => {
  const DISCONNECTED = "The remote host is disconnected. Reconnect before using host work.";
  const failedRead = <T>(data: T | null, observedAt: string | null) => ({
    data,
    error: DISCONNECTED,
    failureKind: "error" as const,
    observedAt,
  });
  const offlineInput = (overrides: Partial<BuildDiagnosticsPanelModelInput> = {}) =>
    createInput({
      connectionLive: false,
      runtimeStatus: createHostRuntimeStatusContextValue({
        statusByKind: { opencode: createHostRuntimeStatusFixture({ kind: "opencode" }) },
        streamError: "Runtime updates are unavailable.",
        isCurrent: false,
      }),
      pathCheck: failedRead({ ok: true, error: null }, "2026-02-22T07:00:00.000Z"),
      gitCheck: failedRead(GIT_CHECK, "2026-02-22T07:00:00.000Z"),
      taskStoreCheck: failedRead(createTaskStoreCheckFixture(), "2026-02-22T07:30:00.000Z"),
      ...overrides,
    });

  test("says once that the last results can be out of date and counts no read failure", () => {
    const model = buildDiagnosticsPanelModel(offlineInput());

    expect(model.overview).toEqual({
      tone: "warning",
      title: "Diagnostics need a live connection",
      description:
        "These are the last results. They can be out of date until the host connection is live again.",
      issues: [],
    });
    expect(issueMessages(model)).toEqual([]);
    expect(model.hasHostBlockingFailure).toBe(false);
    expect(model.hasWorkspaceBlockingFailure).toBe(false);
    expect(model.isSummaryChecking).toBe(false);
    expect(model.summaryState.label).toBe("Healthy");

    for (const check of [hostCheck(model, "path"), hostCheck(model, "git")]) {
      expect(check.status).toEqual({ health: "ok", label: "Available" });
      expect(check.errors).toEqual([]);
      expect(check.notice).toBeNull();
    }
    const taskStore = workspaceCheck(model, "task-store");
    expect(taskStore.status.health).toBe("ok");
    expect(taskStore.errors).toEqual([]);
    expect(taskStore.notice).toBeNull();

    // The overview holds the one note, so the runtimes card repeats none.
    expect(model.host.runtimes.notice).toBeNull();
    expect(model.host.runtimes.entries[0]?.status).toEqual({ health: "ok", label: "Ready" });
  });

  test("shows a check that has no result as unavailable, not as checking or failed", () => {
    const model = buildDiagnosticsPanelModel(
      offlineInput({
        runtimeStatus: createHostRuntimeStatusContextValue({
          statusByKind: {},
          snapshot: null,
          isLoading: true,
          isCurrent: false,
        }),
        runtimeDefinitionsError: DISCONNECTED,
        gitCheck: failedRead(null, null),
        taskStoreCheck: createObservedCheckFixture(),
      }),
    );

    expect(hostCheck(model, "git")).toMatchObject({
      status: { health: "neutral", label: "Unavailable" },
      notice: null,
      errors: [],
    });
    expect(workspaceCheck(model, "task-store").status.label).toBe("Unavailable");
    expect(hostCheck(model, "mcp-bridge").status.label).toBe("Unavailable");
    expect(model.host.runtimes.entries.map((entry) => entry.status.label)).toEqual([
      "Unavailable",
      "Unavailable",
      "Unavailable",
      "Unavailable",
    ]);
    expect(issueMessages(model)).toEqual([]);
    expect(model.overview.title).toBe("Diagnostics need a live connection");
  });

  test("keeps an issue of the last result and marks it as out of date", () => {
    const model = buildDiagnosticsPanelModel(
      offlineInput({
        gitCheck: failedRead(
          { ...GIT_CHECK, ok: false, error: "Git is missing." },
          "2026-02-22T07:00:00.000Z",
        ),
      }),
    );

    expect(issueMessages(model)).toEqual(["Git is missing."]);
    expect(model.overview).toMatchObject({
      tone: "critical",
      title: "1 issue needs attention",
      description:
        "These are the last results. They can be out of date until the host connection is live again.",
    });
  });
});
