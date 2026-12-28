import { EMPTY_PROMPT_SETTINGS } from "@openducktor/workflows";
import { describe, expect, mock, test } from "bun:test";
import type { PromptSettings } from "@openducktor/workflows";
import type { AgentSessionState } from "../../../types/agent-orchestrator";
import { createTaskCardFixture } from "../../../test-support/shared-test-fixtures";
import {
  createLoadAgentSessionHistory,
  loadSessionHistoryIntoStore,
} from "./session-history-loader";
import {
  createHistoryLoadHarness,
  createSession,
  historyReadGeneration,
  sessionTarget,
  unexpectedLoadSessionHistoryPage,
} from "./session-history-loader.test-support";
import { createWorkflowSessionHistoryPromptPolicy } from "./workflow-session-history-policy";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";

const createPromptPolicy = (
  loadPromptSettings = async (): Promise<PromptSettings> => EMPTY_PROMPT_SETTINGS,
) =>
  createWorkflowSessionHistoryPromptPolicy({
    workspaceId: "workspace-1",
    taskRef: { current: [] },
    loadPromptSettings,
  });

describe("session history loader scope", () => {
  test("loads repository history from the active workspace", async () => {
    const repositorySession: AgentSessionState = {
      ...createSession(),
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
    };
    const harness = createHistoryLoadHarness(repositorySession);
    let historyWorkspaceId: string | undefined;
    const loadAgentSessionHistory = createLoadAgentSessionHistory({
      workspaceId: "active-workspace",
      adapter: {
        loadSessionHistoryPage: unexpectedLoadSessionHistoryPage,
        loadSessionHistory: async (input) => {
          historyWorkspaceId = input.workspaceId;
          return [];
        },
      },
      repoEpochRef: { current: 0 },
      currentWorkspaceIdRef: { current: "active-workspace" },
      readSessionSnapshot: harness.readSessionSnapshot,
      updateSession: harness.updateSession,
      loadSystemPromptContext: createPromptPolicy(),
      historyReadGeneration,
    });

    await loadAgentSessionHistory(sessionTarget);

    expect(historyWorkspaceId).toBe("active-workspace");
  });

  test("rejects history loading for an unbound session without repository context", async () => {
    const unboundSession: AgentSessionState = {
      ...createSession(),
      sessionAssociation: { kind: "unbound" },
    };
    const harness = createHistoryLoadHarness(unboundSession);
    const loadPromptSettings = mock(async (): Promise<PromptSettings> => EMPTY_PROMPT_SETTINGS);
    const loadSessionHistory = mock(async () => []);
    const loadAgentSessionHistory = createLoadAgentSessionHistory({
      workspaceId: "workspace-1",
      adapter: { loadSessionHistory, loadSessionHistoryPage: unexpectedLoadSessionHistoryPage },
      repoEpochRef: { current: 0 },
      currentWorkspaceIdRef: { current: "workspace-1" },
      readSessionSnapshot: harness.readSessionSnapshot,
      updateSession: harness.updateSession,
      loadSystemPromptContext: createPromptPolicy(loadPromptSettings),
      historyReadGeneration,
    });

    await expect(loadAgentSessionHistory(sessionTarget)).rejects.toThrow(
      "Cannot load history for unbound session 'external-1'; repository or workflow context is required.",
    );

    expect(loadPromptSettings).not.toHaveBeenCalled();
    expect(loadSessionHistory).not.toHaveBeenCalled();
    expect(harness.session.historyLoadState).toBe("not_requested");
  });

  test("loads workflow history from the active workspace", async () => {
    const workflowSession = createSession();
    const harness = createHistoryLoadHarness(workflowSession);
    const loadPromptSettings = mock(async (): Promise<PromptSettings> => EMPTY_PROMPT_SETTINGS);
    const loadSessionHistory = mock(async () => []);
    const loadAgentSessionHistory = createLoadAgentSessionHistory({
      workspaceId: "workspace-1",
      adapter: { loadSessionHistory, loadSessionHistoryPage: unexpectedLoadSessionHistoryPage },
      repoEpochRef: { current: 0 },
      currentWorkspaceIdRef: { current: "workspace-1" },
      readSessionSnapshot: harness.readSessionSnapshot,
      updateSession: harness.updateSession,
      loadSystemPromptContext: createWorkflowSessionHistoryPromptPolicy({
        workspaceId: "workspace-1",
        taskRef: { current: [createTaskCardFixture({ id: "task-1" })] },
        loadPromptSettings,
      }),
      historyReadGeneration,
    });

    await expect(loadAgentSessionHistory(sessionTarget)).resolves.not.toBeNull();

    expect(loadPromptSettings).toHaveBeenCalled();
    expect(loadSessionHistory).toHaveBeenCalledWith(
      expect.objectContaining({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace-1" }),
    );
    expect(harness.session.historyLoadState).toBe("loaded");
  });

  test("forwards repository scope when loading a live repository session", async () => {
    const repositorySession: AgentSessionState = {
      ...createSession(),
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
    };
    const harness = createHistoryLoadHarness(repositorySession);
    const loadPromptSettings = mock(async (): Promise<PromptSettings> => EMPTY_PROMPT_SETTINGS);
    let historyInput:
      | Parameters<
          Parameters<typeof loadSessionHistoryIntoStore>[0]["adapter"]["loadSessionHistory"]
        >[0]
      | null = null;

    await loadSessionHistoryIntoStore({
      workspaceId: "workspace-1",
      adapter: {
        loadSessionHistoryPage: unexpectedLoadSessionHistoryPage,
        loadSessionHistory: async (input) => {
          historyInput = input;
          return [];
        },
      },
      readSessionSnapshot: harness.readSessionSnapshot,
      updateSession: harness.updateSession,
      identity: sessionTarget,
      loadSystemPromptContext: createPromptPolicy(loadPromptSettings),
      isStaleRepoOperation: () => false,
      historyReadGeneration,
    });

    expect(historyInput).toMatchObject({
      externalSessionId: "external-1",
      sessionScope: { kind: "repository", workspaceId: "workspace-1" },
    });
    expect(loadPromptSettings).not.toHaveBeenCalled();
  });
});
