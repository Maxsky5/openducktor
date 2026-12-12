import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import type { AgentSessionAssociation } from "@openducktor/contracts";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import { buildWorkViewLinks } from "@/features/session/header/work-view-links";
import {
  buildTerminalRouteParams,
  readTerminalRouteContext,
} from "@/navigation/terminal-route-params";
import { resolveTerminalChatDestination } from "./terminal-chat-destination";

const chatSession: AgentSessionIdentity = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "ext-chat-1",
  runtimeKind: "opencode",
  workingDirectory: "/repo",
};

const taskSession: AgentSessionIdentity = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "ext-task-1",
  runtimeKind: "codex",
  workingDirectory: "/repo/wt",
};

const taskAnchorSession: AgentSessionIdentity = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "ext-task-anchor",
  runtimeKind: "opencode",
  workingDirectory: "/repo/wt",
};

const workflowAssociation: AgentSessionAssociation = {
  kind: "workflow",
  workspaceId: "ws-1",
  taskId: "task-1",
  role: "build",
};

describe("terminal route params and work view links", () => {
  test("round-trips task route context with origin session and readOnly flag", () => {
    const params = buildTerminalRouteParams(
      { workspaceId: "ws-1", taskId: "task-1" },
      { originSession: taskSession, readOnly: true },
    );

    expect(params).toEqual({
      workspaceId: "ws-1",
      taskId: "task-1",
      originRunnerId: TEST_RUNNER_ID,
      originExternalSessionId: "ext-task-1",
      originRuntimeKind: "codex",
      originWorkingDirectory: "/repo/wt",
      readOnly: "1",
    });

    expect(readTerminalRouteContext(params)).toEqual({
      originSession: taskSession,
      readOnly: true,
    });
  });

  test("ignores incomplete or invalid task origin params instead of fabricating an origin", () => {
    expect(
      readTerminalRouteContext({
        workspaceId: "ws-1",
        taskId: "task-1",
        originRunnerId: TEST_RUNNER_ID,
        originExternalSessionId: "ext-task-1",
        originRuntimeKind: "codex",
      }),
    ).toEqual({
      originSession: null,
      readOnly: false,
    });

    expect(
      readTerminalRouteContext({
        workspaceId: "ws-1",
        taskId: "task-1",
        originRunnerId: TEST_RUNNER_ID,
        originExternalSessionId: "ext-task-1",
        originRuntimeKind: "not-a-runtime",
        originWorkingDirectory: "/repo/wt",
      }),
    ).toEqual({
      originSession: null,
      readOnly: false,
    });
  });

  test("round-trips chat route context with optional readOnly", () => {
    const params = buildTerminalRouteParams(
      { workspaceId: "ws-1", ...chatSession },
      { originSession: null, readOnly: false },
    );
    expect(params).toEqual({
      workspaceId: "ws-1",
      ...chatSession,
    });
    expect(readTerminalRouteContext(params)).toEqual({
      originSession: null,
      readOnly: false,
    });
  });

  test("buildWorkViewLinks carries originSession for task sessions and omits it for task-only views", () => {
    const taskSessionLinks = buildWorkViewLinks(
      { workspaceId: "ws-1", taskId: "task-1" },
      { sessionIdentity: taskSession },
    );
    const taskTerminalRoute = taskSessionLinks.find((link) => link.key === "terminals")?.route;
    expect(taskTerminalRoute?.params).toEqual({
      workspaceId: "ws-1",
      taskId: "task-1",
      originRunnerId: TEST_RUNNER_ID,
      originExternalSessionId: "ext-task-1",
      originRuntimeKind: "codex",
      originWorkingDirectory: "/repo/wt",
    });

    const taskOnlyLinks = buildWorkViewLinks({ workspaceId: "ws-1", taskId: "task-1" });
    const taskOnlyTerminalRoute = taskOnlyLinks.find((link) => link.key === "terminals")?.route;
    expect(taskOnlyTerminalRoute?.params).toEqual({
      workspaceId: "ws-1",
      taskId: "task-1",
    });

    const readOnlyChatLinks = buildWorkViewLinks(
      { workspaceId: "ws-1", ...chatSession },
      { readOnly: true },
    );
    const chatTerminalRoute = readOnlyChatLinks.find((link) => link.key === "terminals")?.route;
    expect(chatTerminalRoute?.params).toEqual({
      workspaceId: "ws-1",
      ...chatSession,
      readOnly: "1",
    });
  });
});

describe("resolveTerminalChatDestination", () => {
  test("resolves an active editable chat session and blocks read-only, archived, waiting, or handoff-blocked chats", () => {
    const ownerRef = { kind: "chat" as const, workspaceId: "ws-1", ...chatSession };
    const routeContext = { originSession: null, readOnly: false };
    const base = {
      ownerRef,
      chatRecordId: "ws-chat-1",
      chatArchived: false,
      routeContext,
      sessionAssociation: null,
      isWaitingInput: false,
      isReadOnlyByHandoff: false,
      taskDraftAnchor: null,
    };

    expect(resolveTerminalChatDestination(base)).toEqual({
      identity: {
        workspaceId: "ws-1",
        workspaceSessionId: "ws-chat-1",
      },
      taskId: null,
    });

    expect(
      resolveTerminalChatDestination({
        ...base,
        routeContext: { ...routeContext, readOnly: true },
      }),
    ).toBeNull();
    expect(resolveTerminalChatDestination({ ...base, chatArchived: true })).toBeNull();
    expect(resolveTerminalChatDestination({ ...base, isWaitingInput: true })).toBeNull();
    expect(resolveTerminalChatDestination({ ...base, isReadOnlyByHandoff: true })).toBeNull();
  });

  test("resolves a verified task-origin session and blocks task-only or mismatched destinations", () => {
    const ownerRef = { kind: "task" as const, workspaceId: "ws-1", taskId: "task-1" };
    const base = {
      ownerRef,
      chatRecordId: null,
      chatArchived: false,
      routeContext: {
        originSession: taskSession,
        readOnly: false,
      },
      sessionAssociation: workflowAssociation,
      isWaitingInput: false,
      isReadOnlyByHandoff: false,
      taskDraftAnchor: null,
    };

    expect(resolveTerminalChatDestination(base)).toEqual({
      identity: {
        workspaceId: "ws-1",
        ...taskSession,
      },
      taskId: "task-1",
    });

    expect(resolveTerminalChatDestination({ ...base, taskDraftAnchor: taskAnchorSession })).toEqual(
      {
        identity: {
          workspaceId: "ws-1",
          ...taskAnchorSession,
        },
        taskId: "task-1",
      },
    );

    // Task-only view has no origin session.
    expect(
      resolveTerminalChatDestination({
        ...base,
        routeContext: { originSession: null, readOnly: false },
      }),
    ).toBeNull();

    // Session association must belong to the same workspace and task.
    expect(
      resolveTerminalChatDestination({
        ...base,
        sessionAssociation: { ...workflowAssociation, taskId: "other-task" },
      }),
    ).toBeNull();
    expect(
      resolveTerminalChatDestination({
        ...base,
        sessionAssociation: { ...workflowAssociation, workspaceId: "other-ws" },
      }),
    ).toBeNull();
    expect(resolveTerminalChatDestination({ ...base, sessionAssociation: null })).toBeNull();

    // Waiting input and handoff read-only block editing.
    expect(resolveTerminalChatDestination({ ...base, isWaitingInput: true })).toBeNull();
    expect(resolveTerminalChatDestination({ ...base, isReadOnlyByHandoff: true })).toBeNull();
  });
});
