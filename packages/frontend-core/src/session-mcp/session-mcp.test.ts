import { describe, expect, test } from "bun:test";
import { sessionMcpOptionsInputSchema, type WorkspaceSession } from "@openducktor/contracts";
import { createAgentChatDraftStore } from "../drafts/agent-chat-draft-store";
import { createNewWorkspaceSessionDraftStore } from "../drafts/new-workspace-session-draft-store";
import { createMemoryClientStorage } from "../platform/client-storage";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { workspaceSessionForkInput } from "../workspace-sessions/fork/workspace-session-fork-form";
import {
  compactSessionMcpOverrides,
  effectiveSessionMcpEnabled,
  resolveDraftMcpTarget,
  toggleSessionMcpOverride,
} from "./session-mcp-overrides";
import { resolveTaskStartMcpTarget, sessionMcpOptionsQueryOptions } from "./session-mcp-queries";

describe("session MCP frontend-core model", () => {
  test("toggles, compacts, and ignores locked or managed servers", () => {
    const github = { name: "github", defaultEnabled: true, lockedReason: null };
    const locked = { name: "locked", defaultEnabled: false, lockedReason: "Managed" };

    expect(effectiveSessionMcpEnabled(undefined, github)).toBe(true);
    const afterOff = toggleSessionMcpOverride(undefined, github, false);
    expect(afterOff).toEqual({ github: false });
    expect(effectiveSessionMcpEnabled(afterOff, github)).toBe(false);
    expect(toggleSessionMcpOverride(afterOff, github, true)).toBeUndefined();
    expect(toggleSessionMcpOverride(afterOff, locked, true)).toEqual({ github: false });
    expect(compactSessionMcpOverrides({ openducktor: false, github: false })).toEqual({
      github: false,
    });
  });

  test("resolves draft and task-start MCP target folders", () => {
    expect(
      resolveDraftMcpTarget({ location: "existing_worktree", existingWorktreeDirectory: "/wt-1" }),
    ).toEqual({ workingDirectory: "/wt-1" });
    expect(
      resolveDraftMcpTarget({ location: "local_worktree", existingWorktreeDirectory: "/wt-1" }),
    ).toEqual({ workingDirectory: null });

    expect(resolveTaskStartMcpTarget({ selectedStartMode: "reuse" })).toBeNull();
    expect(
      resolveTaskStartMcpTarget({ selectedStartMode: "fork", sourceWorkingDirectory: "/wt-2" }),
    ).toEqual({ workingDirectory: "/wt-2" });
    expect(
      resolveTaskStartMcpTarget({ selectedStartMode: "fresh", taskId: "t1", role: "build" }),
    ).toEqual({ taskId: "t1", role: "build" });
  });

  test("draft store persists mcpServerOverrides and clears them on runtime or folder change", () => {
    const storage = createMemoryClientStorage();
    const chatDrafts = createAgentChatDraftStore({
      storage,
      stageAttachment: async () => {
        throw new Error("unused");
      },
    });
    const store = createNewWorkspaceSessionDraftStore({ storage, chatDrafts });
    const draft = store.createDraft("ws-1");

    store.updateOptions(draft.id, {
      selectedModel: { runtimeKind: "claude", providerId: "anthropic", modelId: "claude-sonnet" },
      mcpServerOverrides: { github: false },
    });
    expect(store.getDraft(draft.id)?.options.mcpServerOverrides).toEqual({ github: false });

    store.updateOptions(draft.id, {
      selectedModel: { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
    });
    expect(store.getDraft(draft.id)?.options.mcpServerOverrides).toBeUndefined();

    store.updateOptions(draft.id, { mcpServerOverrides: { linear: true } });
    store.updateOptions(draft.id, {
      location: "existing_worktree",
      existingWorktreeDirectory: "/wt-1",
    });
    expect(store.getDraft(draft.id)?.options.mcpServerOverrides).toBeUndefined();
  });

  test("gates fork mcpServerOverrides on host capability", () => {
    const record: WorkspaceSession = {
      id: "ws-ses-1",
      runtimeKind: "claude",
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "ext-1",
      executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
      roleSnapshot: null,
      selectedModel: null,
      generatedTitle: "Chat",
      manualTitle: null,
      targetBranch: null,
      createdAt: 1,
      updatedAt: 1,
      archivedAt: null,
      mcpServerOverrides: { github: false },
    };
    const base = {
      workspaceId: "ws-1",
      record,
      point: { messageId: "msg-1" },
      destination: "same_folder" as const,
      worktree: { mode: "from_name" as const, name: "", branchName: null },
      branchPrefix: "feat",
      defaultsReady: true,
      mcpServerOverrides: { github: false },
    };
    expect(
      workspaceSessionForkInput({ ...base, supportsSessionMcp: false })?.mcpServerOverrides,
    ).toBeUndefined();
    expect(
      workspaceSessionForkInput({ ...base, supportsSessionMcp: true })?.mcpServerOverrides,
    ).toEqual({
      github: false,
    });
  });

  test("sessionMcpOptionsQueryOptions sends a strict input to the runner of the session folder", async () => {
    const received: Array<ReturnType<typeof sessionMcpOptionsInputSchema.parse>> = [];
    const connection = createTestClientConnection({
      client: {
        sessionMcpOptions: async (input) => {
          received.push(sessionMcpOptionsInputSchema.parse(input));
          return { runtimeKind: "opencode", workingDirectory: "/repo", servers: [], note: null };
        },
      },
    });
    await connection.queryClient.fetchQuery(
      sessionMcpOptionsQueryOptions({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "ws-1",
        runtimeKind: "opencode",
        target: { workingDirectory: null },
      }),
    );
    expect(received).toEqual([
      {
        runnerId: TEST_RUNNER_ID,
        workspace: { workspaceId: "ws-1" },
        runtimeKind: "opencode",
        target: { workingDirectory: null },
      },
    ]);

    const defaultKey = sessionMcpOptionsQueryOptions({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "ws-1",
      runtimeKind: "codex",
      target: { workingDirectory: "/repo" },
    }).queryKey;
    const otherRunnerKey = sessionMcpOptionsQueryOptions({
      runnerId: "00000000-0000-4000-8000-000000000002",
      workspaceId: "ws-1",
      runtimeKind: "codex",
      target: { workingDirectory: "/repo" },
    }).queryKey;
    expect(otherRunnerKey).not.toEqual(defaultKey);
    const namedOptions = sessionMcpOptionsQueryOptions({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "ws-1",
      runtimeKind: "codex",
      runtimeProfileId: "codex-work",
      target: { workingDirectory: "/repo" },
    });
    expect(namedOptions.queryKey).not.toEqual(defaultKey);
    await connection.queryClient.fetchQuery(namedOptions);
    expect(received[1]).toEqual({
      runnerId: TEST_RUNNER_ID,
      workspace: { workspaceId: "ws-1" },
      runtimeKind: "codex",
      runtimeProfileId: "codex-work",
      target: { workingDirectory: "/repo" },
    });
    connection.dispose();
  });
});
