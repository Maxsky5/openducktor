import "../../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { RuntimeDefinitionsContext } from "../../../app-state/app-state-contexts";
import { createAgentSessionsStore } from "../../agent-sessions-store";
import {
  AgentSessionHistoryLoadContext,
  AgentSessionReadModelStateContext,
  AgentSessionsContext,
  HostRuntimeStatusContext,
} from "../../session-contexts";
import { createRuntimeDefinitionsContextValue } from "../../../test-support/runtime-hook-harness";
import {
  createAgentSessionFixture,
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
} from "../../../test-support/shared-test-fixtures";
import type { AgentSessionState } from "../../../types/agent-orchestrator";
import type { AgentSessionReadModelLoadState } from "../../../types/agent-session-read-model";
import { useSessionHistoryPreload } from "./use-session-history-preload";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";

const identity = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "session-1",
  runtimeKind: "opencode" as const,
  workingDirectory: "/repo/worktree",
};

const renderPreload = ({
  sessions,
  readModel = { kind: "ready", workspaceId: "workspace-1" },
  runtimeState = "ready",
  read = async () => null,
}: {
  sessions: AgentSessionState[];
  readModel?: AgentSessionReadModelLoadState;
  runtimeState?: "ready" | "starting";
  read?: () => Promise<AgentSessionState | null>;
}) => {
  const store = createAgentSessionsStore("/repo");
  for (const session of sessions) store.replaceSession(session);
  const load = mock(read);
  const wrapper = ({ children }: PropsWithChildren) => (
    <RuntimeDefinitionsContext value={createRuntimeDefinitionsContextValue()}>
      <HostRuntimeStatusContext
        value={createHostRuntimeStatusContextValue({
          statusByKind: {
            opencode: createHostRuntimeStatusFixture({ kind: "opencode", state: runtimeState }),
          },
        })}
      >
        <AgentSessionReadModelStateContext
          value={{
            sessionReadModelLoadState: readModel,
            workspaceSessionRecordsError: null,
            reloadSessionReadModel: () => {},
            getSessionFault: () => null,
          }}
        >
          <AgentSessionHistoryLoadContext value={{ loadAgentSessionHistory: load }}>
            <AgentSessionsContext value={store}>{children}</AgentSessionsContext>
          </AgentSessionHistoryLoadContext>
        </AgentSessionReadModelStateContext>
      </HostRuntimeStatusContext>
    </RuntimeDefinitionsContext>
  );
  const { result } = renderHook(() => useSessionHistoryPreload(), { wrapper });
  return { preload: result.current, load };
};

const preloadWith = (
  options: Omit<Parameters<typeof renderPreload>[0], "sessions"> & {
    session: AgentSessionState | null;
  },
) => {
  const { session, ...rest } = options;
  const { preload, load } = renderPreload({ ...rest, sessions: session ? [session] : [] });
  preload(identity);
  return load;
};

describe("useSessionHistoryPreload", () => {
  test("reads the history of a session that an open would read", () => {
    const load = preloadWith({
      session: createAgentSessionFixture({ ...identity, historyLoadState: "not_requested" }),
    });

    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(identity);
  });

  test.each(["loaded", "loading", "failed"] as const)(
    "does not read a history that is %s",
    (historyLoadState) => {
      const load = preloadWith({
        session: createAgentSessionFixture({ ...identity, historyLoadState }),
      });

      expect(load).not.toHaveBeenCalled();
    },
  );

  test("does not read a session of another workspace", () => {
    expect(preloadWith({ session: null })).not.toHaveBeenCalled();
  });

  test("waits for the session read model and the runtime", () => {
    const session = createAgentSessionFixture({ ...identity, historyLoadState: "not_requested" });

    expect(
      preloadWith({ session, readModel: { kind: "loading", workspaceId: "workspace-1" } }),
    ).not.toHaveBeenCalled();
    expect(preloadWith({ session, runtimeState: "starting" })).not.toHaveBeenCalled();
  });

  test("reads one session at a time, and drops a preload that comes during a read", async () => {
    const other = { ...identity, externalSessionId: "session-2" };
    const read = Promise.withResolvers<null>();
    const { preload, load } = renderPreload({
      sessions: [
        createAgentSessionFixture({ ...identity, historyLoadState: "not_requested" }),
        createAgentSessionFixture({ ...other, historyLoadState: "not_requested" }),
      ],
      read: () => read.promise,
    });

    preload(identity);
    preload(other);
    expect(load).toHaveBeenCalledTimes(1);

    read.resolve(null);
    await read.promise;
    await Promise.resolve();
    preload(other);
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenLastCalledWith(other);
  });
});
