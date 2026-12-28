import { nativeRow } from "@/features/session-panels/session-child-rows";
import { afterEach, describe, expect, mock, test } from "bun:test";
import {
  REMOTE_AGENT_ASSETS_CAPABILITY,
  REMOTE_SESSION_MCP_CAPABILITY,
  type SessionLiveMcpServersResponse,
  type SessionMcpOptionsResponse,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { connectionHost } from "@openducktor/frontend-core/connection/client-connection";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { useSavedDraftMcpOverrides } from "@openducktor/frontend-core/session-mcp/use-saved-draft-mcp-overrides";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  TEST_RUNNER_ID,
  testWorkspaceCheckout,
  testTwoRunnerWorkspace,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { startWorkspaceSessionRuntime } from "@openducktor/frontend-core/workspace-sessions/create/launch-workspace-session";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { act, createElement, type ReactElement } from "react";
import { MemoryRouter } from "react-router";
import { SessionMcpAccordionField } from "./session-mcp-accordion-field";
import { SessionMcpControl } from "./session-mcp-control";
import { SessionDetailsOverlay } from "../session-details-overlay";

afterEach(() => {
  cleanup();
});

const workspace = testWorkspaceCheckout("/repo", "ws-1");

const renderWithProviders = (
  element: ReactElement,
  options?: {
    hasCapability?: (cap: string) => boolean;
    sessionMcpOptions?: () => Promise<SessionMcpOptionsResponse>;
    loadLiveMcpServers?: () => Promise<SessionLiveMcpServersResponse>;
  },
) => {
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      hasCapability:
        options?.hasCapability ??
        ((cap) => cap === REMOTE_AGENT_ASSETS_CAPABILITY || cap === REMOTE_SESSION_MCP_CAPABILITY),
      client: {
        runnersList: async () => testTwoRunnerWorkspace().list,
        sessionMcpOptions:
          options?.sessionMcpOptions ??
          (async () => ({
            runtimeKind: "claude",
            workingDirectory: "/repo",
            note: null,
            servers: [],
          })),
        agentAssetsMcpConnections: async () => ({
          runtimeKind: "claude",
          servers: [],
        }),
        agentRuntimeLoadSessionMcpServers:
          options?.loadLiveMcpServers ??
          (async () => ({
            availability: "not_live",
          })),
      },
    }),
  });
  return render(
    createElement(
      ClientConnectionProvider,
      { connection },
      createElement(MemoryRouter, null, element),
    ),
  );
};

describe("SessionMcpControl", () => {
  test("hides completely when session.mcp_servers.v1 capability is absent", () => {
    const view = renderWithProviders(
      createElement(SessionMcpControl, {
        mode: "editable",
        workspace,
        runtimeKind: "claude",
        target: { workingDirectory: "/repo" },
        overrides: undefined,
        onChangeOverrides: () => {},
      }),
      { hasCapability: (cap) => cap === REMOTE_AGENT_ASSETS_CAPABILITY },
    );
    expect(view.container.textContent).toBe("");
  });

  test("editable mode loads options, toggles unlocked servers, shows Agent assets link for locked servers, and resets", async () => {
    const onChangeOverrides = mock(() => {});
    const view = renderWithProviders(
      createElement(SessionMcpControl, {
        mode: "editable",
        workspace,
        runtimeKind: "claude",
        target: { workingDirectory: "/repo" },
        overrides: { github: false },
        onChangeOverrides,
      }),
      {
        sessionMcpOptions: async () => ({
          runtimeKind: "claude",
          workingDirectory: "/repo",
          note: null,
          servers: [
            { name: "github", defaultEnabled: true, lockedReason: null, settingsAction: null },
            {
              name: "deniedOne",
              defaultEnabled: false,
              lockedReason: "Blocked by deniedMcpServers.",
              settingsAction: "agent_assets",
            },
          ],
        }),
      },
    );

    fireEvent.click(view.getByRole("button", { name: /MCP/i }));
    await waitFor(() => {
      expect(view.getByText("github")).toBeTruthy();
      expect(view.getByText("deniedOne")).toBeTruthy();
    });
    expect(view.getByText("Blocked by deniedMcpServers.")).toBeTruthy();
    expect(view.getByRole("button", { name: /Agent assets/i })).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: /Reset/i }));
    expect(onChangeOverrides).toHaveBeenCalledWith(undefined);
  });

  test("SessionMcpAccordionField starts collapsed with enabled summary, expands inline, toggles servers, and resets", async () => {
    const onChangeOverrides = mock(() => {});
    const view = renderWithProviders(
      createElement(SessionMcpAccordionField, {
        workspace,
        runtimeKind: "claude",
        target: { workingDirectory: "/repo" },
        overrides: { github: false },
        onChangeOverrides,
      }),
      {
        sessionMcpOptions: async () => ({
          runtimeKind: "claude",
          workingDirectory: "/repo",
          note: null,
          servers: [
            { name: "semble", defaultEnabled: true, lockedReason: null, settingsAction: null },
            { name: "github", defaultEnabled: true, lockedReason: null, settingsAction: null },
            { name: "sentry", defaultEnabled: false, lockedReason: null, settingsAction: null },
          ],
        }),
      },
    );

    const trigger = view.getByTestId("session-mcp-trigger");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => {
      expect(trigger.textContent).toContain("1 of 3 enabled");
      expect(trigger.textContent).toContain("semble");
      expect(view.getByTestId("session-mcp-override-count").textContent).toBe("1 changed");
    });
    expect(view.queryByRole("switch", { name: "Toggle MCP server semble" })).toBeNull();

    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => {
      expect(view.getByRole("switch", { name: "Toggle MCP server semble" })).toBeTruthy();
      expect(view.getByRole("switch", { name: "Toggle MCP server github" })).toBeTruthy();
    });

    fireEvent.click(view.getByRole("switch", { name: "Toggle MCP server sentry" }));
    expect(onChangeOverrides).toHaveBeenCalledWith({ github: false, sentry: true });

    fireEvent.click(view.getByRole("button", { name: /Reset/i }));
    expect(onChangeOverrides).toHaveBeenCalledWith(undefined);
  });

  test("read-only mode loads live runtime status on open, shows Disabled for session-disabled servers, and shows notices", async () => {
    const view = renderWithProviders(
      createElement(SessionMcpControl, {
        mode: "readonly",
        session: {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "ws-1",
          runtimeKind: "opencode",
          workingDirectory: "/repo",
          externalSessionId: "ses_1",
        },
        mcpNotices: [{ serverName: "legacy", reason: "Server was removed." }],
      }),
      {
        loadLiveMcpServers: async () => ({
          availability: "live",
          note: null,
          servers: [{ name: "github", state: "connected", hiddenForSession: true, error: null }],
        }),
      },
    );

    fireEvent.click(view.getByRole("button", { name: /MCP/i }));
    await waitFor(() => {
      expect(view.getByText("github")).toBeTruthy();
      expect(view.getByText("Disabled")).toBeTruthy();
      expect(view.queryByText("Hidden")).toBeNull();
      expect(view.getByText("Server was removed.")).toBeTruthy();
    });
  });

  test("prefetches live MCP status on pointer hover before opening", async () => {
    const loadLiveMcpServers = mock(async (): Promise<SessionLiveMcpServersResponse> => ({
      availability: "live",
      note: null,
      servers: [{ name: "context7", state: "connected", hiddenForSession: false, error: null }],
    }));
    const view = renderWithProviders(
      createElement(SessionMcpControl, {
        mode: "readonly",
        variant: "header",
        session: {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "ws-1",
          runtimeKind: "opencode",
          workingDirectory: "/repo",
          externalSessionId: "ses_hover",
        },
      }),
      { loadLiveMcpServers },
    );

    expect(loadLiveMcpServers).toHaveBeenCalledTimes(0);
    fireEvent.pointerEnter(view.getByRole("button", { name: /MCP/i }));
    await waitFor(() => {
      expect(loadLiveMcpServers).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(view.getByRole("button", { name: /MCP/i }));
    await waitFor(() => {
      expect(view.getByText("context7")).toBeTruthy();
      expect(view.getByText("Connected")).toBeTruthy();
    });
  });

  test("SessionDetailsOverlay renders live Git stats, subagents, MCP status, and context meter", async () => {
    const onOpenDiffs = mock(() => {});
    const owner = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "ses_overlay_1",
      workingDirectory: "/repo/worktrees/task-1",
      runtimeKind: "opencode",
    } as const;
    const loadLiveMcpServers = mock(async (): Promise<SessionLiveMcpServersResponse> => ({
      availability: "live",
      note: null,
      servers: [
        { name: "semble", state: "connected", hiddenForSession: false, error: null },
        { name: "legacy", state: "disabled", hiddenForSession: false, error: null },
      ],
    }));
    const view = renderWithProviders(
      createElement(SessionDetailsOverlay, {
        runnerId: TEST_RUNNER_ID,
        workingDirectory: "/repo/worktrees/task-1",
        isWorktree: true,
        gitSummary: {
          branch: "feat/demo",
          targetBranch: "origin/main",
          ahead: 3,
          behind: 1,
          additions: 248,
          deletions: 32,
          fileCount: 4,
          scopeLabel: "vs origin/main",
          hasDiffStats: true,
        },
        onOpenDiffs,
        subagents: [
          nativeRow(
            {
              kind: "subagent",
              partId: "sub-3",
              correlationKey: "sub-3",
              description: "Compile",
              status: "error",
            },
            { ...owner, runtimeKind: "codex" },
          ),
          nativeRow(
            {
              kind: "subagent",
              partId: "sub-4",
              correlationKey: "sub-4",
              description: "Check coverage",
              status: "completed",
            },
            { ...owner, runtimeKind: "claude" },
          ),
          nativeRow(
            {
              kind: "subagent",
              partId: "sub-1",
              correlationKey: "sub-1",
              description: "Explore codebase",
              status: "running",
            },
            owner,
          ),
          nativeRow(
            {
              kind: "subagent",
              partId: "sub-2",
              correlationKey: "sub-2",
              description: "Verify schema",
              status: "completed",
              startedAtMs: 0,
              endedAtMs: 14000,
            },
            owner,
          ),
        ],
        externalSessionId: "ses_overlay_1",
        contextUsage: { totalTokens: 53600, contextWindow: 270000 },
        mcp: {
          mode: "readonly",
          session: {
            runnerId: TEST_RUNNER_ID,
            workspaceId: "ws-1",
            runtimeKind: "opencode",
            workingDirectory: "/repo/worktrees/task-1",
            externalSessionId: "ses_overlay_1",
          },
        },
      }),
      { loadLiveMcpServers },
    );

    const trigger = view.getByRole("button", { name: "Session details" });
    fireEvent.pointerEnter(trigger);
    await waitFor(() => {
      expect(loadLiveMcpServers).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(trigger);
    await waitFor(() => {
      expect(view.getByRole("group", { name: "Runner" }).textContent).toBe("This computer");
      expect(view.getByText("/repo/worktrees/task-1")).toBeTruthy();
      expect(view.queryByText("Worktree")).toBeNull();
      expect(view.queryByText("Synced")).toBeNull();
      expect(view.getByText("feat/demo")).toBeTruthy();
      expect(view.getByText("→ origin/main")).toBeTruthy();
      expect(view.getByText("+248")).toBeTruthy();
      expect(view.getByText("-32")).toBeTruthy();
      expect(view.getByText("4 files")).toBeTruthy();
      expect(view.getByText("Check coverage")).toBeTruthy();
      expect(view.getByText("Explore codebase")).toBeTruthy();
      expect(view.getByText("Verify schema")).toBeTruthy();
      expect(view.getByText("1 running")).toBeTruthy();
      expect(view.getByText("14s")).toBeTruthy();
      expect(view.getByText("1/2")).toBeTruthy();
      expect(view.getByText("19.9%")).toBeTruthy();
      expect(view.getByText("53.6k / 270k")).toBeTruthy();
    });

    const subagents = view.getByRole("button", { name: "Subagents 1 running", expanded: true });
    expect(view.getByRole("img", { name: "Running" })).toBeTruthy();
    expect(view.getByRole("button", { name: /Compile/ }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    fireEvent.click(subagents);
    expect(view.queryByText("Explore codebase")).toBeNull();

    const mcpToggle = view.getByRole("button", { name: /^MCP servers/ });
    expect(mcpToggle.getAttribute("aria-expanded")).toBe("false");
    expect(view.queryByText("semble")).toBeNull();
    fireEvent.click(mcpToggle);
    expect(mcpToggle.getAttribute("aria-expanded")).toBe("true");
    expect(view.getByText("semble")).toBeTruthy();
    expect(view.getByText("Connected")).toBeTruthy();
    fireEvent.click(mcpToggle);
    expect(mcpToggle.getAttribute("aria-expanded")).toBe("false");
    expect(view.queryByText("semble")).toBeNull();

    fireEvent.click(view.getByTestId("session-details-changes"));
    expect(onOpenDiffs).toHaveBeenCalledTimes(1);
  });

  test("SessionDetailsOverlay renders a dedicated role row with icon and kind badge for workspace session roles", async () => {
    const view = renderWithProviders(
      createElement(SessionDetailsOverlay, {
        roleLabel: "Workflow designer",
        roleKindLabel: "Built-in role",
        workingDirectory: "/repo",
      }),
    );

    fireEvent.click(view.getByRole("button", { name: "Session details" }));
    await waitFor(() => {
      expect(view.getByRole("img", { name: "Built-in role" })).toBeTruthy();
      expect(view.getByText("Workflow designer")).toBeTruthy();
      expect(view.getByText("Built-in role")).toBeTruthy();
    });
  });

  test("SessionDetailsOverlay shows Changes row with No changes and expandable ANSI-cleaned MCP error details", async () => {
    const onOpenDiffs = mock(() => {});
    const view = renderWithProviders(
      createElement(SessionDetailsOverlay, {
        workingDirectory: "/repo/worktrees/clean-task",
        isWorktree: true,
        gitSummary: {
          branch: "feat/clean",
          targetBranch: "origin/main",
          ahead: 0,
          behind: 0,
          additions: 0,
          deletions: 0,
          fileCount: 0,
          scopeLabel: "vs origin/main",
          hasDiffStats: true,
        },
        onOpenDiffs,
        mcp: {
          mode: "readonly",
          session: {
            runnerId: TEST_RUNNER_ID,
            workspaceId: "ws-1",
            runtimeKind: "opencode",
            workingDirectory: "/repo/worktrees/clean-task",
            externalSessionId: "ses_err_1",
          },
        },
      }),
      {
        loadLiveMcpServers: async () => ({
          availability: "live",
          note: null,
          servers: [
            {
              name: "vibe_kanban",
              state: "failed",
              hiddenForSession: false,
              error:
                "Connection closed: MCP server process exited with code 1:\n\u001b[2m2026-12-09T21:58:05Z\u001b[0m \u001b[34mDEBUG\u001b[0m [vibe-kanban-mcp] Starting server",
            },
          ],
        }),
      },
    );

    fireEvent.click(view.getByRole("button", { name: "Session details" }));
    await waitFor(() => {
      expect(view.getByText("No changes")).toBeTruthy();
    });

    fireEvent.click(view.getByRole("button", { name: /^MCP servers/ }));
    await waitFor(() => {
      expect(view.getByText("vibe_kanban")).toBeTruthy();
      expect(view.getByText("Failed")).toBeTruthy();
    });

    expect(view.queryByTestId("session-mcp-error-details")).toBeNull();
    const errorToggle = view.getByTestId("session-mcp-error-toggle");
    expect(errorToggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(errorToggle);
    expect(errorToggle.getAttribute("aria-expanded")).toBe("true");
    const details = view.getByTestId("session-mcp-error-details");
    expect(details.textContent).toContain(
      "Connection closed: MCP server process exited with code 1",
    );
    expect(details.textContent).toContain(
      "2026-12-09T21:58:05Z DEBUG [vibe-kanban-mcp] Starting server",
    );
    expect(details.textContent).not.toContain("[34m");

    fireEvent.click(view.getByTestId("session-details-changes"));
    expect(onOpenDiffs).toHaveBeenCalledTimes(1);
  });

  test("startWorkspaceSessionRuntime waits for pending draft MCP override saves before starting", async () => {
    const events: string[] = [];
    let resolveFirstSave!: () => void;
    const baseRecord: WorkspaceSession = {
      id: "ws-draft-1",
      runtimeKind: "codex",
      runnerId: TEST_RUNNER_ID,
      externalSessionId: null,
      executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
      roleSnapshot: null,
      selectedModel: null,
      generatedTitle: null,
      manualTitle: null,
      targetBranch: null,
      createdAt: 1000,
      updatedAt: 1000,
      archivedAt: null,
    };
    const connection = createTestClientConnection({
      client: {
        workspaceSessionSetDraftMcpServers: async (input) => {
          events.push(`save:start:${JSON.stringify(input.mcpServerOverrides)}`);
          await new Promise<void>((resolve) => {
            resolveFirstSave = resolve;
          });
          events.push("save:done");
          return { ...baseRecord, mcpServerOverrides: input.mcpServerOverrides };
        },
        workspaceSessionStart: async () => {
          events.push("runtime:start");
          return {
            session: { ...baseRecord, externalSessionId: "ses_1" },
            runtimeSession: null,
          };
        },
      },
    });
    const store = createAgentSessionsStore();
    let triggerSave!: () => Promise<void>;
    function Probe() {
      const draftMcp = useSavedDraftMcpOverrides({ workspace, record: baseRecord });
      triggerSave = () => draftMcp.saveDraftMcpServers({ github: false });
      return null;
    }

    render(createElement(ClientConnectionProvider, { connection }, createElement(Probe)));
    let savePromise!: Promise<void>;
    act(() => {
      savePromise = triggerSave();
    });
    const startPromise = startWorkspaceSessionRuntime({
      host: connectionHost(connection.queryClient),
      store,
      queryClient: connection.queryClient,
      workspace,
      sessionId: baseRecord.id,
    });
    await waitFor(() => {
      expect(events).toEqual(['save:start:{"github":false}']);
    });
    await act(async () => {
      resolveFirstSave();
      await Promise.all([savePromise, startPromise]);
    });
    expect(events).toEqual(['save:start:{"github":false}', "save:done", "runtime:start"]);
    connection.dispose();
  });
});
