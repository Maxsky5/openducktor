import "../../test-support/dom-environment";
import { expect, mock, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { createAgentSessionsStore } from "../agent-sessions-store";
import { AgentSessionsContext } from "../session-contexts";
import { createAgentSessionFixture } from "../../test-support/shared-test-fixtures";
import { applyAgentSessionLiveDelta } from "../agent-orchestrator/session-read-model/agent-session-live-projection";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import { useChatSessionPreparation, useTaskReattach } from "./use-chat-session-preparation";
import { SessionViewContext } from "../navigation/session-view-context";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { createTestClientConnection } from "../../test-support/test-client-connection";

const identity: AgentSessionIdentity = {
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "claude",
  workingDirectory: "/repo",
  externalSessionId: "session",
};

const setup = (livePresence: "present" | "unobserved" = "present") => {
  const store = createAgentSessionsStore("/repo");
  const queryClient = new QueryClient();
  store.replaceSession(createAgentSessionFixture({ ...identity, livePresence }));
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <AgentSessionsContext value={store}>{children}</AgentSessionsContext>
    </QueryClientProvider>
  );
  const remove = () =>
    store.setSessionCollection((current) =>
      applyAgentSessionLiveDelta({
        current,
        envelope: { type: "session_removed", ref: { workspaceId: "workspace-1", ...identity } },
      }),
    );
  const attach = () =>
    store.updateSession(identity, (session) => ({ ...session, livePresence: "present" }));
  return { wrapper, remove, attach };
};

test("restores a parent and its side chat without competing for the task lifecycle lock", async () => {
  const started: string[] = [];
  const first = Promise.withResolvers<void>();
  const connection = createTestClientConnection({
    client: {
      agentSessionControlResume: async ({ externalSessionId }) => {
        started.push(externalSessionId);
        if (externalSessionId === "parent") await first.promise;
        return {
          ...identity,
          externalSessionId,
          status: "idle",
          startedAt: "2026-02-22T09:00:00.000Z",
          sessionAssociation: {
            kind: "workflow",
            workspaceId: "workspace",
            taskId: "task",
            role: "build",
          },
        };
      },
    },
  });
  const store = createAgentSessionsStore("/repo");
  function useOpenTab(externalSessionId: string) {
    const target = { ...identity, externalSessionId };
    const prepare = useTaskReattach({
      identity: target,
      workspaceId: "workspace",
      taskId: "task",
      role: "build",
    });
    return useChatSessionPreparation({
      identity: target,
      targetKey: externalSessionId,
      enabled: true,
      prepare,
    });
  }
  const view = renderHook(() => [useOpenTab("parent"), useOpenTab("child")], {
    wrapper: ({ children }) => (
      <ClientConnectionProvider connection={connection}>
        <AgentSessionsContext value={store}>{children}</AgentSessionsContext>
      </ClientConnectionProvider>
    ),
  });
  try {
    view.rerender();
    expect(started).toEqual(["parent"]);
    await act(async () => first.resolve());
    expect(started).toEqual(["parent", "child"]);
    expect(view.result.current.map(({ ready }) => ready)).toEqual([true, true]);
  } finally {
    first.resolve();
    view.unmount();
  }
});

test.each([true, false])(
  "effect replay shares preparation and receives its result, success=%s",
  async (succeeds) => {
    const h = setup();
    const pending = Promise.withResolvers<void>();
    const prepare = mock(() => pending.promise);
    const view = renderHook(
      () => useChatSessionPreparation({ identity, targetKey: "A", enabled: true, prepare }),
      { wrapper: h.wrapper, reactStrictMode: true },
    );
    try {
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(view.result.current).toEqual({ ready: false, error: null });
      await act(async () => {
        if (succeeds) pending.resolve();
        else pending.reject(new Error("Runtime could not attach"));
      });
      expect(view.result.current).toEqual({
        ready: succeeds,
        error: succeeds ? null : "Runtime could not attach",
      });
      view.rerender();
      expect(prepare).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
      pending.resolve();
    }
  },
);

test("a hidden view waits to reopen a closed session and reuses a live preparation on return", async () => {
  const h = setup();
  let isActive = true;
  const next = Promise.withResolvers<void>();
  const prepare = mock(() => (prepare.mock.calls.length === 1 ? Promise.resolve() : next.promise));
  const wrapper = ({ children }: PropsWithChildren) => (
    <h.wrapper>
      <SessionViewContext value={{ id: "view", isActive }}>{children}</SessionViewContext>
    </h.wrapper>
  );
  const view = renderHook(
    () => useChatSessionPreparation({ identity, targetKey: "A", enabled: true, prepare }),
    { wrapper },
  );
  try {
    await act(async () => {});
    expect(view.result.current.ready).toBe(true);
    isActive = false;
    view.rerender();
    act(h.remove);
    expect(view.result.current.ready).toBe(false);
    expect(prepare).toHaveBeenCalledTimes(1);
    isActive = true;
    view.rerender();
    expect(view.result.current.ready).toBe(false);
    expect(prepare).toHaveBeenCalledTimes(2);
    isActive = false;
    view.rerender();
    await act(async () => {
      h.attach();
      next.resolve();
    });
    expect(prepare).toHaveBeenCalledTimes(2);
    isActive = true;
    view.rerender();
    await act(async () => {});
    expect(view.result.current.ready).toBe(true);
    isActive = false;
    view.rerender();
    isActive = true;
    view.rerender();
    expect(view.result.current.ready).toBe(true);
    expect(prepare).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
    next.resolve();
  }
});

// A startup that already prepared the session, or a hidden view, keeps the first attempt from
// starting. A stop then closes the session before the attempt starts, so it is not a failure.
test("a session that closes before its preparation starts prepares again without a failure", async () => {
  const h = setup();
  let isActive = false;
  const pending = Promise.withResolvers<void>();
  const prepare = mock(() => pending.promise);
  const wrapper = ({ children }: PropsWithChildren) => (
    <h.wrapper>
      <SessionViewContext value={{ id: "view", isActive }}>{children}</SessionViewContext>
    </h.wrapper>
  );
  const view = renderHook(
    () => useChatSessionPreparation({ identity, targetKey: "A", enabled: true, prepare }),
    { wrapper },
  );
  try {
    expect(prepare).toHaveBeenCalledTimes(0);
    act(h.remove);
    isActive = true;
    view.rerender();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(view.result.current).toEqual({ ready: false, error: null });
    await act(async () => {
      h.attach();
      pending.resolve();
    });
    expect(view.result.current).toEqual({ ready: true, error: null });
  } finally {
    view.unmount();
    pending.resolve();
  }
});

// A startup that prepares the session first, or a hidden view, takes the result of a running
// attempt away. A stop after that result closes a ready session, so it is not a failure.
test("a session that closes after an unobserved preparation prepares again", async () => {
  const h = setup();
  const prepare = mock(async () => {});
  const view = renderHook<ReturnType<typeof useChatSessionPreparation>, { isActive: boolean }>(
    ({ isActive }) =>
      useChatSessionPreparation({ identity, targetKey: "A", enabled: true, isActive, prepare }),
    { initialProps: { isActive: true }, wrapper: h.wrapper },
  );
  try {
    view.rerender({ isActive: false });
    await act(async () => {});
    act(h.remove);
    view.rerender({ isActive: true });
    expect(prepare).toHaveBeenCalledTimes(2);
    await act(async () => h.attach());
    expect(view.result.current).toEqual({ ready: true, error: null });
  } finally {
    view.unmount();
  }
});

test("switching chats discards a late result from the old chat", async () => {
  const { wrapper } = setup();
  const old = Promise.withResolvers<void>();
  const next = Promise.withResolvers<void>();
  const prepare = mock(() => (prepare.mock.calls.length === 1 ? old.promise : next.promise));
  const view = renderHook(
    ({ targetKey }) => useChatSessionPreparation({ identity, targetKey, enabled: true, prepare }),
    { initialProps: { targetKey: "A" }, wrapper },
  );
  try {
    view.rerender({ targetKey: "B" });
    await act(async () => old.resolve());
    expect(view.result.current.ready).toBe(false);
    await act(async () => next.resolve());
    expect(view.result.current.ready).toBe(true);
  } finally {
    view.unmount();
  }
});

test("a new visit blocks the first render until the session is prepared again", async () => {
  const { wrapper } = setup();
  const next = Promise.withResolvers<void>();
  const prepare = mock(() => (prepare.mock.calls.length === 1 ? Promise.resolve() : next.promise));
  const states: boolean[] = [];
  const view = renderHook(
    ({ targetKey }) => {
      const result = useChatSessionPreparation({ identity, targetKey, enabled: true, prepare });
      states.push(result.ready);
      return result;
    },
    { initialProps: { targetKey: "A:1" }, wrapper },
  );
  try {
    await act(async () => {});
    expect(view.result.current.ready).toBe(true);
    states.length = 0;
    view.rerender({ targetKey: "A:2" });
    expect(states).not.toContain(true);
    await act(async () => next.resolve());
    expect(view.result.current.ready).toBe(true);
  } finally {
    view.unmount();
  }
});

test("a new visit keeps the failure of the session on screen until its retry settles", async () => {
  const { wrapper } = setup();
  const retry = Promise.withResolvers<void>();
  const prepare = mock(() =>
    prepare.mock.calls.length === 1
      ? Promise.reject(new Error("Earlier operation is uncertain"))
      : retry.promise,
  );
  const errors: (string | null)[] = [];
  const view = renderHook(
    ({ targetKey }) => {
      const result = useChatSessionPreparation({ identity, targetKey, enabled: true, prepare });
      errors.push(result.error);
      return result;
    },
    { initialProps: { targetKey: "A:1" }, wrapper },
  );
  try {
    await act(async () => {});
    errors.length = 0;
    view.rerender({ targetKey: "A:2" });
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(errors).toEqual(errors.map(() => "Earlier operation is uncertain"));
    expect(view.result.current.ready).toBe(false);
    await act(async () => retry.resolve());
    expect(view.result.current).toEqual({ ready: true, error: null });

    // The retry cleared the failure, so the next visit does not bring it back.
    errors.length = 0;
    view.rerender({ targetKey: "A:3" });
    expect(errors).toEqual(errors.map(() => null));
  } finally {
    view.unmount();
  }
});

test("losing runtime readiness blocks Send and starts a fresh preparation after recovery", async () => {
  const { wrapper } = setup();
  const next = Promise.withResolvers<void>();
  const prepare = mock(() => (prepare.mock.calls.length === 1 ? Promise.resolve() : next.promise));
  const view = renderHook(
    ({ enabled }) => useChatSessionPreparation({ identity, targetKey: "A", enabled, prepare }),
    { initialProps: { enabled: true }, wrapper },
  );
  try {
    await act(async () => {});
    expect(view.result.current.ready).toBe(true);
    view.rerender({ enabled: false });
    expect(view.result.current.ready).toBe(false);
    view.rerender({ enabled: true });
    expect(view.result.current.ready).toBe(false);
    await act(async () => next.resolve());
    expect(view.result.current.ready).toBe(true);
    expect(prepare).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
  }
});

test.each([true, false])(
  "owner removal prepares again before Send, success=%s",
  async (succeeds) => {
    const h = setup();
    const next = Promise.withResolvers<void>();
    const prepare = mock(() =>
      prepare.mock.calls.length === 1 ? Promise.resolve() : next.promise,
    );
    const states: boolean[] = [];
    const view = renderHook(
      () => {
        const result = useChatSessionPreparation({
          identity,
          targetKey: "A",
          enabled: true,
          prepare,
        });
        states.push(result.ready);
        return result;
      },
      { wrapper: h.wrapper },
    );
    try {
      await act(async () => {});
      expect(view.result.current.ready).toBe(true);
      states.length = 0;
      act(h.remove);
      expect(states).not.toContain(true);
      expect(view.result.current.ready).toBe(false);
      expect(prepare).toHaveBeenCalledTimes(2);
      await act(async () => {
        if (succeeds) {
          h.attach();
          next.resolve();
        } else next.reject(new Error("Could not reopen the session"));
      });
      expect(view.result.current).toEqual({
        ready: succeeds,
        error: succeeds ? null : "Could not reopen the session",
      });
      view.rerender();
      expect(prepare).toHaveBeenCalledTimes(2);
    } finally {
      view.unmount();
    }
  },
);

test("owner removal during preparation rejects a late success, including batched presence changes", async () => {
  const h = setup("unobserved");
  const pending = Promise.withResolvers<void>();
  const prepare = mock(() => pending.promise);
  const view = renderHook(
    () => useChatSessionPreparation({ identity, targetKey: "A", enabled: true, prepare }),
    { wrapper: h.wrapper },
  );
  try {
    act(() => {
      h.attach();
      h.remove();
    });
    await act(async () => pending.resolve());
    expect(view.result.current.ready).toBe(false);
    expect(view.result.current.error).toContain("closed during preparation");
    expect(prepare).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
  }
});

test.each([true, false])(
  "binding a closed session reports a failure, preparation settled=%s",
  async (settled) => {
    const h = setup();
    const pending = Promise.withResolvers<void>();
    const prepare = mock(() => pending.promise);
    const view = renderHook<
      ReturnType<typeof useChatSessionPreparation>,
      { identity: AgentSessionIdentity | null }
    >(
      ({ identity: target }) =>
        useChatSessionPreparation({ identity: target, targetKey: "draft", enabled: true, prepare }),
      { initialProps: { identity: null }, wrapper: h.wrapper },
    );
    try {
      act(h.remove);
      if (settled) await act(async () => pending.resolve());
      view.rerender({ identity });
      if (!settled) await act(async () => pending.resolve());
      expect(view.result.current.ready).toBe(false);
      expect(view.result.current.error).toContain("closed during preparation");
      view.rerender({ identity });
      expect(prepare).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  },
);

test("retries preparation after returning to a session that closed during preparation", async () => {
  const h = setup("unobserved");
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  let call = 0;
  const prepare = mock(() => {
    call += 1;
    return call === 1 ? first.promise : second.promise;
  });
  const view = renderHook<ReturnType<typeof useChatSessionPreparation>, { isActive: boolean }>(
    ({ isActive }) =>
      useChatSessionPreparation({ identity, targetKey: "A", enabled: true, isActive, prepare }),
    { initialProps: { isActive: true }, wrapper: h.wrapper },
  );
  try {
    act(() => {
      h.attach();
      h.remove();
    });
    await act(async () => first.resolve());
    expect(view.result.current.ready).toBe(false);
    expect(view.result.current.error).toContain("closed during preparation");
    expect(prepare).toHaveBeenCalledTimes(1);

    // Leaving and returning to the session retries preparation instead of staying wedged.
    view.rerender({ isActive: false });
    act(h.attach);
    view.rerender({ isActive: true });
    expect(prepare).toHaveBeenCalledTimes(2);
    await act(async () => second.resolve());
    expect(view.result.current).toEqual({ ready: true, error: null });
  } finally {
    view.unmount();
  }
});

test("retries preparation on return when an in-flight attempt rejected while inactive", async () => {
  const h = setup();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  let call = 0;
  const prepare = mock(() => {
    call += 1;
    return call === 1 ? first.promise : second.promise;
  });
  const view = renderHook<ReturnType<typeof useChatSessionPreparation>, { isActive: boolean }>(
    ({ isActive }) =>
      useChatSessionPreparation({ identity, targetKey: "A", enabled: true, isActive, prepare }),
    { initialProps: { isActive: true }, wrapper: h.wrapper },
  );
  try {
    expect(prepare).toHaveBeenCalledTimes(1);
    view.rerender({ isActive: false });
    await act(async () => {
      first.reject(new Error("transient failure"));
      await Promise.resolve();
    });

    view.rerender({ isActive: true });
    expect(prepare).toHaveBeenCalledTimes(2);
    await act(async () => second.resolve());
    expect(view.result.current).toEqual({ ready: true, error: null });
  } finally {
    view.unmount();
  }
});
