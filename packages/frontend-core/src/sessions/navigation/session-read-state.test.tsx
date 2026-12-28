import "../../test-support/dom-environment";
import { afterEach, expect, test } from "bun:test";
import type {
  AgentSessionLiveEnvelope,
  AgentSessionLiveSnapshot,
  AgentSessionRecord,
  WorkspaceSession,
} from "@openducktor/contracts";
import { toAgentSessionIdentity } from "../../lib/agent-session-identity";
import { agentSessionQueryKeys } from "../../queries/agent-sessions";
import { targetReadKey } from "./session-read-keys";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import type { AppVisibility } from "../../platform/app-visibility";
import { updateSessionSnooze } from "../../queries/session-snoozes";
import { workspaceSessionQueryKeys } from "../../queries/workspace-sessions";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { createLiveSnapshotEnvelope } from "../../test-support/agent-session-live-fixture";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import { WorkspaceActivityContext } from "../../workspace-activity/workspace-activity-context";
import { createWorkspaceActivityObserver } from "../../workspace-activity/workspace-activity-observer";
import type { SessionNavigationTarget } from "./session-navigation-target";
import { SessionReadStateProvider, useSessionUnreadKey } from "./session-read-state";
import { sessionReadStateKey } from "./session-read-state-store";
import {
  usePublishVisibleSessionTarget,
  VisibleSessionTargetProvider,
} from "./visible-session-target";
import {
  testRunnersList,
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "../../test-support/runner-fixture";

const identity: AgentSessionIdentity = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "native-chat",
  runtimeKind: "opencode",
  workingDirectory: "/alpha",
};
const target: SessionNavigationTarget = {
  kind: "workspace_session",
  workspaceId: "alpha",
  sessionId: "chat",
};
const idleSession: AgentSessionLiveSnapshot = {
  ref: { workspaceId: "alpha", ...identity },
  activity: "idle",
  title: "Chat",
  startedAt: new Date(1000).toISOString(),
  pendingApprovals: [],
  pendingQuestions: [],
  contextUsage: null,
};

const observers: ReturnType<typeof createWorkspaceActivityObserver>[] = [];
afterEach(() => {
  cleanup();
  observers.splice(0).forEach((observer) => observer.dispose());
});

const createVisibility = () => {
  const listeners = new Set<() => void>();
  let hidden = false;
  const visibility: AppVisibility = {
    isHidden: () => hidden,
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
  };
  const setHidden = (next: boolean) => {
    hidden = next;
    for (const listener of listeners) listener();
  };
  return { visibility, setHidden };
};

const createObserver = () => {
  let emit: ((envelope: AgentSessionLiveEnvelope) => void) | null = null;
  const observer = createWorkspaceActivityObserver({
    observe: (_input, listener) => {
      emit = listener;
      return () => {
        emit = null;
      };
    },
    archivedSessions: {
      load: async () => {},
      read: () => ({ status: "ready", keys: new Set() }),
      subscribe: () => () => {},
    },
  });
  observers.push(observer);
  observer.syncWorkspaces(
    [{ workspaceId: "alpha", workspaceName: "Alpha", checkouts: testWorkspaceRecordCheckouts() }],
    testRunnersList().runners,
  );
  const send = (envelope: AgentSessionLiveEnvelope) => {
    if (!emit) throw new Error("The live observer is missing.");
    emit(envelope);
  };
  send(createLiveSnapshotEnvelope({ workspaceId: "alpha", sessions: [idleSession] }));
  return { observer, send };
};

/** The unread state that the sidebar row of a task session reads. */
function TaskRow({ record }: { record: AgentSessionRecord }): ReactElement {
  const readKey = targetReadKey({
    kind: "task_session",
    workspaceId: "alpha",
    taskId: "task-1",
    role: record.role,
    identity: toAgentSessionIdentity(record),
  });
  return <output aria-label="Task unread">{String(useSessionUnreadKey(readKey))}</output>;
}

function VisibleChat(): ReactElement {
  usePublishVisibleSessionTarget(target, identity);
  const unread = useSessionUnreadKey(sessionReadStateKey("alpha", identity));
  return <output aria-label="Unread">{String(unread)}</output>;
}

const renderReadState = (extra: ReactElement | null = null) => {
  const { visibility, setHidden } = createVisibility();
  const { observer, send } = createObserver();
  const { queryClient } = createTestClientConnection();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceActivityContext value={observer}>
        <VisibleSessionTargetProvider>
          <SessionReadStateProvider visibility={visibility}>
            <VisibleChat />
            {extra}
          </SessionReadStateProvider>
        </VisibleSessionTargetProvider>
      </WorkspaceActivityContext>
    </QueryClientProvider>,
  );
  const unread = () => view.getByLabelText("Unread").textContent;
  return { queryClient, setHidden, send, unread, view };
};

test("keeps a completion of the visible session unread while the app is hidden, then reads it when the app shows", () => {
  const { setHidden, send, unread } = renderReadState();

  act(() => {
    send({ type: "session_upsert", session: { ...idleSession, activity: "running" } });
    send({ type: "session_upsert", session: idleSession });
  });
  expect(unread()).toBe("false");

  act(() => setHidden(true));
  act(() => {
    send({ type: "session_upsert", session: { ...idleSession, activity: "running" } });
    send({ type: "session_upsert", session: idleSession });
  });
  expect(unread()).toBe("true");

  act(() => setHidden(false));
  expect(unread()).toBe("false");
});

test("marks a session unread when its snooze time ends, unless this client shows it", () => {
  const { queryClient, setHidden, unread } = renderReadState();
  const record: WorkspaceSession = {
    runnerId: TEST_RUNNER_ID,
    id: "chat",
    runtimeKind: "opencode",
    externalSessionId: "native-chat",
    executionTarget: { kind: "local_repo_root", workingDirectory: "/alpha" },
    roleSnapshot: null,
    selectedModel: null,
    targetBranch: null,
    generatedTitle: "Chat",
    manualTitle: null,
    createdAt: 1000,
    updatedAt: 1000,
    archivedAt: null,
  };
  queryClient.setQueryData(workspaceSessionQueryKeys.list("alpha", false), [record]);
  const wake = (timedWake: boolean) => {
    const change: Parameters<typeof updateSessionSnooze>[1] = {
      workspaceId: "alpha",
      chat: { kind: "workspace_session", workspaceId: "alpha", sessionId: "chat" },
      snooze: null,
    };
    if (timedWake) change.timedWake = true;
    act(() => updateSessionSnooze(queryClient, change));
  };

  wake(true);
  expect(unread()).toBe("false");

  act(() => setHidden(true));
  wake(false);
  expect(unread()).toBe("false");
  wake(true);
  expect(unread()).toBe("true");
});

test("marks the row of a task conversation unread at its timed wake, also after a runtime handoff", () => {
  const native = (externalSessionId: string) => ({
    externalSessionId,
    runtimeKind: "codex" as const,
    workingDirectory: "/repos/alpha",
  });
  const first: AgentSessionRecord = {
    runnerId: TEST_RUNNER_ID,
    ...native("first"),
    role: "build",
    startedAt: "2026-09-30T08:00:00.000Z",
    selectedModel: null,
    handoff: {
      links: [
        {
          runnerId: TEST_RUNNER_ID,
          from: native("first"),
          to: native("second"),
          firstMessageId: "message-1",
          partialHistory: false,
        },
      ],
    },
  };
  // The session that the handoff reached is the active session, so the task row shows it.
  const second: AgentSessionRecord = {
    runnerId: TEST_RUNNER_ID,
    ...native("second"),
    role: "build",
    startedAt: "2026-09-30T09:00:00.000Z",
    selectedModel: null,
  };
  const { queryClient, view } = renderReadState(<TaskRow record={second} />);
  queryClient.setQueryData(agentSessionQueryKeys.list({ workspaceId: "alpha" }, "task-1"), [
    first,
    second,
  ]);
  expect(view.getByLabelText("Task unread").textContent).toBe("false");

  act(() =>
    updateSessionSnooze(queryClient, {
      workspaceId: "alpha",
      chat: {
        kind: "task_session",
        workspaceId: "alpha",
        taskId: "task-1",
        role: "build",
        first: native("first"),
      },
      snooze: null,
      timedWake: true,
    }),
  );
  expect(view.getByLabelText("Task unread").textContent).toBe("true");
});
