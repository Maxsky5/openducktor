import "../../test-support/dom-environment";
import { describe, expect, jest, mock, test } from "bun:test";
import {
  REMOTE_SESSION_MENTIONS_CAPABILITY,
  type SessionAddress,
  type SessionDirectoryEntry,
  type SessionDirectoryListInput,
  type SessionDirectoryListResult,
  type SessionDirectorySearchContext,
} from "@openducktor/contracts";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type PropsWithChildren } from "react";
import type { ClientConnection } from "../../connection/client-connection";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { sessionEntryFixture } from "../../test-support/session-directory-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../../test-support/test-client-connection";
import { setupTestingLibraryFakeTimers } from "../../test-support/testing-library-fake-timers";
import {
  type SessionMentionScope,
  useSessionMentionResults,
  useSessionMentionScope,
} from "./session-mentions";

setupTestingLibraryFakeTimers();

const wrapperFor =
  (connection: ClientConnection) =>
  ({ children }: PropsWithChildren) =>
    createElement(ClientConnectionProvider, { connection }, children);

type ScopeHookProps = {
  workspaceId: string | null;
  current: SessionDirectorySearchContext | null;
};

type ResultsHookProps = {
  scope: SessionMentionScope | null;
  query: string | null;
};

describe("useSessionMentionScope", () => {
  test("projects only schema-valid context fields, supports unstarted tasks, and stays referentially stable", () => {
    const connection = createTestClientConnection();
    const taskAddress: SessionAddress = {
      workspaceId: "ws-1",
      kind: "task",
      taskId: "odt-42",
      role: "build",
      externalSessionId: "ses-1",
    };

    const view = renderHook<SessionMentionScope | null, ScopeHookProps>(
      ({ workspaceId, current }) => useSessionMentionScope(workspaceId, current),
      {
        initialProps: { workspaceId: "ws-1", current: taskAddress },
        wrapper: wrapperFor(connection),
      },
    );

    const first = view.result.current;
    expect(first?.directory).toEqual({
      workspaceId: "ws-1",
      currentSessionId: "task:odt-42:ses-1",
      context: { kind: "task", taskId: "odt-42", externalSessionId: "ses-1" },
    });

    // Inline object with identical primitive values preserves reference equality.
    view.rerender({
      workspaceId: "ws-1",
      current: { kind: "task", taskId: "odt-42", externalSessionId: "ses-1" },
    });
    expect(view.result.current).toBe(first);

    // Unstarted task tab has task context without self-exclusion ID.
    view.rerender({ workspaceId: "ws-1", current: { kind: "task", taskId: "odt-42" } });
    expect(view.result.current?.directory).toEqual({
      workspaceId: "ws-1",
      currentSessionId: null,
      context: { kind: "task", taskId: "odt-42" },
    });

    // Null current produces workspace-only scope with null context.
    view.rerender({ workspaceId: "ws-1", current: null });
    expect(view.result.current?.directory).toEqual({
      workspaceId: "ws-1",
      currentSessionId: null,
      context: null,
    });

    view.unmount();
  });
});

describe("useSessionMentionResults", () => {
  const entryA = sessionEntryFixture(
    { workspaceId: "ws-1", kind: "task", taskId: "odt-1", role: "build", externalSessionId: "a" },
    "Auth A",
  );
  const entryB = sessionEntryFixture(
    { workspaceId: "ws-1", kind: "task", taskId: "odt-2", role: "build", externalSessionId: "b" },
    "Auth B",
  );

  const taskContextA: SessionDirectorySearchContext = {
    kind: "task",
    taskId: "odt-1",
    externalSessionId: "self",
  };
  const taskContextB: SessionDirectorySearchContext = {
    kind: "task",
    taskId: "odt-2",
    externalSessionId: "self",
  };

  const scopeTaskA: SessionMentionScope = {
    directory: {
      workspaceId: "ws-1",
      currentSessionId: "task:odt-1:self",
      context: taskContextA,
    },
  };
  const scopeTaskB: SessionMentionScope = {
    directory: {
      workspaceId: "ws-1",
      currentSessionId: "task:odt-2:self",
      context: taskContextB,
    },
  };

  test("proposes only same-context sessions immediately on bare @, keeps same-context placeholder rows while typing, and drops stale rows on context switch or close", async () => {
    const entryAInContext: SessionDirectoryEntry = { ...entryA, inCurrentContext: true };
    const entryBInContext: SessionDirectoryEntry = { ...entryB, inCurrentContext: true };
    const requests: SessionDirectoryListInput[] = [];
    let pendingNext: PromiseWithResolvers<SessionDirectoryListResult> | null = null;
    const connection = createTestClientConnection({
      client: {
        sessionDirectoryList: async (input) => {
          requests.push(input);
          if (pendingNext) {
            const current = pendingNext;
            pendingNext = null;
            return current.promise;
          }
          if (input.context?.kind === "task" && input.context.taskId === "odt-2") {
            return { entries: [entryBInContext, entryA], total: 2, nextCursor: null };
          }
          return { entries: [entryAInContext, entryB], total: 2, nextCursor: null };
        },
      },
    });

    const draftScope: SessionMentionScope = {
      directory: {
        workspaceId: "ws-1",
        currentSessionId: null,
        context: null,
      },
    };
    const view = renderHook<ReturnType<typeof useSessionMentionResults>, ResultsHookProps>(
      ({ scope, query }) => useSessionMentionResults(scope, query),
      {
        initialProps: { scope: draftScope, query: "" },
        wrapper: wrapperFor(connection),
      },
    );

    // Bare `@` without task/chat context (such as a new chat draft) does not query.
    act(() => {
      jest.advanceTimersByTime(200);
    });
    expect(requests).toHaveLength(0);
    expect(view.result.current).toEqual({ entries: [], error: null, isPending: false });

    // Bare `@` inside a task queries immediately (no 100 ms debounce) scoped to the task and keeps
    // only `inCurrentContext` sessions.
    view.rerender({ scope: scopeTaskA, query: "" });
    await waitFor(() => expect(view.result.current.entries).toEqual([entryAInContext]));
    expect(requests[0]).toMatchObject({
      workspaceId: "ws-1",
      query: "",
      taskId: "odt-1",
      context: taskContextA,
      allWorkspaces: false,
    });

    // Typing `"a"` waits 100 ms then sends task A context across all workspaces.
    view.rerender({ scope: scopeTaskA, query: "a" });
    expect(view.result.current.isPending).toBe(true);
    expect(requests).toHaveLength(1);
    act(() => {
      jest.advanceTimersByTime(100);
    });
    await waitFor(() => expect(requests).toHaveLength(2));
    await waitFor(() => expect(view.result.current.entries).toEqual([entryAInContext, entryB]));
    expect(requests[1]).toMatchObject({
      query: "a",
      context: taskContextA,
      allWorkspaces: true,
    });

    // Typing `"au"` in the SAME context keeps previous entries visible via scoped placeholderData while loading.
    const requestAu = Promise.withResolvers<SessionDirectoryListResult>();
    pendingNext = requestAu;
    view.rerender({ scope: scopeTaskA, query: "au" });
    act(() => {
      jest.advanceTimersByTime(100);
    });
    await waitFor(() => expect(requests).toHaveLength(3));
    expect(view.result.current.entries).toEqual([entryAInContext, entryB]);
    expect(view.result.current.isPending).toBe(true);
    await act(async () => {
      requestAu.resolve({ entries: [entryAInContext], total: 1, nextCursor: null });
    });

    // Switching composer context immediately clears stale task-A entries instead of reusing them.
    const requestTaskB = Promise.withResolvers<SessionDirectoryListResult>();
    pendingNext = requestTaskB;
    view.rerender({ scope: scopeTaskB, query: "au" });
    expect(view.result.current.entries).toEqual([]);
    expect(view.result.current.isPending).toBe(true);
    act(() => {
      jest.advanceTimersByTime(100);
    });
    await waitFor(() => expect(requests).toHaveLength(4));
    expect(requests[3]?.context).toEqual(taskContextB);
    expect(view.result.current.entries).toEqual([]);
    await act(async () => {
      requestTaskB.resolve({ entries: [entryBInContext], total: 1, nextCursor: null });
    });
    await waitFor(() => expect(view.result.current.entries).toEqual([entryBInContext]));

    // Closing `@` immediately clears results and cancels any pending debounce without fetching.
    const countBeforeClose = requests.length;
    view.rerender({ scope: scopeTaskB, query: "auth" });
    view.rerender({ scope: scopeTaskB, query: null });
    expect(view.result.current).toEqual({ entries: [], error: null, isPending: false });
    act(() => {
      jest.advanceTimersByTime(200);
    });
    expect(requests).toHaveLength(countBeforeClose);

    view.unmount();
  });

  test("omits context, filters currentSessionId, and caps at 5 on older hosts without session.directory_context.v1", async () => {
    const selfEntry = sessionEntryFixture(
      { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "c-self" },
      "Self chat",
    );
    const others: SessionDirectoryEntry[] = Array.from({ length: 5 }, (_, index) =>
      sessionEntryFixture(
        { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: `c-${index}` },
        `Chat ${index}`,
      ),
    );
    const search = mock(async (_input: SessionDirectoryListInput) => ({
      entries: [selfEntry, ...others],
      total: 6,
      nextCursor: null,
    }));
    const host = createTestHostConnection({
      hasCapability: (capability) => capability === REMOTE_SESSION_MENTIONS_CAPABILITY,
      client: { sessionDirectoryList: search },
    });
    const connection = createTestClientConnection({ host });
    const scope: SessionMentionScope = {
      directory: {
        workspaceId: "ws-1",
        currentSessionId: selfEntry.sessionId,
        context: { kind: "workspace", workspaceSessionId: "c-self" },
      },
    };

    const view = renderHook<ReturnType<typeof useSessionMentionResults>, { query: string }>(
      ({ query }) => useSessionMentionResults(scope, query),
      {
        initialProps: { query: "" },
        wrapper: wrapperFor(connection),
      },
    );

    // Older hosts without context ranking skip bare `@`.
    act(() => {
      jest.advanceTimersByTime(200);
    });
    expect(search).toHaveBeenCalledTimes(0);

    view.rerender({ query: "chat" });
    act(() => {
      jest.advanceTimersByTime(100);
    });
    await waitFor(() => expect(view.result.current.entries).toHaveLength(5));
    expect(search.mock.calls[0]?.[0]).toMatchObject({
      limit: 6,
    });
    expect(search.mock.calls[0]?.[0]?.context).toBeUndefined();
    expect(view.result.current.entries.map(({ sessionId }) => sessionId)).toEqual(
      others.map(({ sessionId }) => sessionId),
    );

    view.unmount();
  });

  test("surfaces search errors without hiding them behind a fallback", async () => {
    const connection = createTestClientConnection({
      client: {
        sessionDirectoryList: async () => {
          throw new Error("Directory unavailable");
        },
      },
    });
    const view = renderHook(() => useSessionMentionResults(scopeTaskA, "auth"), {
      wrapper: wrapperFor(connection),
    });

    await waitFor(() => expect(view.result.current.error).toContain("Directory unavailable"));
    expect(view.result.current.entries).toEqual([]);

    view.unmount();
  });
});
