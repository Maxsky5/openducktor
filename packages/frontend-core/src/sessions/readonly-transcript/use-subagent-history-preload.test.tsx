import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { RuntimeDefinitionsContext } from "../../app-state/app-state-contexts";
import { createAgentOperationsFixture } from "../../test-support/agent-operations-fixture";
import { IsolatedQueryWrapper } from "../../test-support/isolated-query-wrapper";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { createRuntimeDefinitionsContextValue } from "../../test-support/runtime-hook-harness";
import {
  createAgentSessionFixture,
  createHostRuntimeStatusContextValue,
} from "../../test-support/shared-test-fixtures";
import type { AgentSessionState } from "../../types/agent-orchestrator";
import { createAgentSessionsStore } from "../agent-sessions-store";
import {
  AgentOperationsContext,
  AgentSessionHistoryLoadContext,
  AgentSessionReadModelStateContext,
  AgentSessionsContext,
  HostRuntimeStatusContext,
} from "../session-contexts";
import { useRuntimeTranscriptSessionHistory } from "./use-runtime-transcript-session-history";
import { useSubagentHistoryPreload } from "./use-subagent-history-preload";

const WORKSPACE_ID = "workspace-1";
const target = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "child-1",
  runtimeKind: "opencode" as const,
  workingDirectory: "/repo/worktree",
  sessionScope: { kind: "repository" as const, workspaceId: WORKSPACE_ID },
};

const renderPreload = (sessions: AgentSessionState[] = []) => {
  const store = createAgentSessionsStore(WORKSPACE_ID);
  for (const session of sessions) store.replaceSession(session);
  const readSessionHistory = mock(async () => []);
  const loadAgentSessionHistory = mock(async () => null);
  const wrapper = ({ children }: PropsWithChildren) => (
    <IsolatedQueryWrapper>
      <HostRuntimeStatusContext value={createHostRuntimeStatusContextValue()}>
        <RuntimeDefinitionsContext value={createRuntimeDefinitionsContextValue()}>
          <AgentOperationsContext
            value={createAgentOperationsFixture({ readSessionHistory, loadAgentSessionHistory })}
          >
            <AgentSessionHistoryLoadContext value={{ loadAgentSessionHistory }}>
              <AgentSessionReadModelStateContext
                value={{
                  sessionReadModelLoadState: { kind: "ready", workspaceId: WORKSPACE_ID },
                  reloadSessionReadModel: () => {},
                  getSessionFault: () => null,
                  workspaceSessionRecordsError: null,
                }}
              >
                <AgentSessionsContext value={store}>{children}</AgentSessionsContext>
              </AgentSessionReadModelStateContext>
            </AgentSessionHistoryLoadContext>
          </AgentOperationsContext>
        </RuntimeDefinitionsContext>
      </HostRuntimeStatusContext>
    </IsolatedQueryWrapper>
  );
  const hook = renderHook(
    ({ isOpen }: { isOpen: boolean }) => ({
      preload: useSubagentHistoryPreload(WORKSPACE_ID),
      history: useRuntimeTranscriptSessionHistory({
        isOpen,
        workspaceId: WORKSPACE_ID,
        target,
        runtimeReadinessState: "ready",
        liveSession: null,
      }),
    }),
    { wrapper, initialProps: { isOpen: false } },
  );
  return { hook, readSessionHistory, loadAgentSessionHistory };
};

describe("useSubagentHistoryPreload", () => {
  test("shows a preloaded native subagent in the first render of its transcript", async () => {
    const { hook, readSessionHistory } = renderPreload();
    await act(async () => hook.result.current.preload(target));
    await waitFor(() => expect(readSessionHistory).toHaveBeenCalledTimes(1));
    expect(hook.result.current.history.session).toBeNull();
    hook.rerender({ isOpen: true });
    expect(hook.result.current.history.session).not.toBeNull();
    // Without live coverage of the session, the open transcript refreshes the shown history.
    await waitFor(() => expect(hook.result.current.history.isRetryingHistory).toBe(false));
  });

  test("loads a session of the store through the store", async () => {
    const { hook, readSessionHistory, loadAgentSessionHistory } = renderPreload([
      createAgentSessionFixture({
        ...target,
        sessionAssociation: target.sessionScope,
        historyLoadState: "not_requested",
      }),
    ]);
    await act(async () => hook.result.current.preload({ ...target, subagentId: "subagent-1" }));
    expect(loadAgentSessionHistory).toHaveBeenCalledTimes(1);
    expect(readSessionHistory).not.toHaveBeenCalled();
  });
});
