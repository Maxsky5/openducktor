import "../../test-support/dom-environment";
import { expect, mock, test } from "bun:test";
import {
  REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY,
  type AgentSessionHistoryMessage,
  type HandoffLink,
} from "@openducktor/contracts";
import type { AgentSessionHistoryPage } from "@openducktor/core";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { createAgentOperationsFixture } from "../../test-support/agent-operations-fixture";
import { createHostRuntimeStatusContextValue } from "../../test-support/shared-test-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../../test-support/test-client-connection";
import { agentSessionHistoryQueryKeys } from "../../queries/agent-session-history";
import { acceptedLink, chat, target } from "../../test-support/runtime-handoff-fixture";
import { createSessionMessagesState } from "../agent-orchestrator/support/messages";
import { subagentLive } from "../subagent-live";
import { AgentOperationsContext, HostRuntimeStatusContext } from "../session-contexts";
import type {
  AgentOperationsContextValue,
  HostRuntimeStatusContextValue,
} from "../../types/session-slices";
import type { AgentChatTranscriptSession } from "./agent-chat-transcript.types";
import { useRuntimeHandoffTranscript } from "./use-runtime-handoff-transcript";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";

const renderTranscript = ({
  initialSession,
  links,
  readSessionHistory,
  readSessionHistoryPage,
  compactHistoryPages = false,
  runtimeStatus = createHostRuntimeStatusContextValue(),
}: {
  initialSession: AgentChatTranscriptSession;
  links: readonly HandoffLink[];
  readSessionHistory: AgentOperationsContextValue["readSessionHistory"];
  readSessionHistoryPage?: AgentOperationsContextValue["readSessionHistoryPage"];
  compactHistoryPages?: boolean;
  runtimeStatus?: HostRuntimeStatusContextValue;
}) => {
  const overrides: Partial<AgentOperationsContextValue> = { readSessionHistory };
  if (readSessionHistoryPage) {
    overrides.readSessionHistoryPage = readSessionHistoryPage;
  }
  const operations = createAgentOperationsFixture(overrides);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const connection = createTestClientConnection(
    compactHistoryPages
      ? {
          queryClient,
          host: createTestHostConnection({
            hasCapability: (capability) => capability === REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY,
          }),
        }
      : { queryClient },
  );
  const wrapper = ({ children }: PropsWithChildren) => (
    <ClientConnectionProvider connection={connection}>
      <HostRuntimeStatusContext value={runtimeStatus}>
        <AgentOperationsContext value={operations}>{children}</AgentOperationsContext>
      </HostRuntimeStatusContext>
    </ClientConnectionProvider>
  );
  const rendered = mock(() => {});
  const hook = renderHook(
    (session: AgentChatTranscriptSession) => {
      rendered();
      return useRuntimeHandoffTranscript({
        session,
        chat,
        workspaceId: chat.workspaceId,
        scope: { kind: "repository", workspaceId: chat.workspaceId },
        links: links.map((link) => ({ ...link })),
      });
    },
    { wrapper, initialProps: initialSession },
  );
  return {
    ...hook,
    queryClient,
    connection,
    rendered,
    cleanup: () => {
      hook.unmount();
      queryClient.clear();
    },
  };
};

test("active streaming updates preserve the earlier transcript rows", async () => {
  const timestamp = "2026-11-22T09:00:00.000Z";
  let history: AgentSessionHistoryMessage[] = [
    { messageId: "earlier", role: "assistant", timestamp, text: "Earlier reply", parts: [] },
  ];
  const active = (version: number): AgentChatTranscriptSession => ({
    ...target,
    activityState: null,
    runtimeStatusMessage: null,
    pendingQuestions: [],
    messages: createSessionMessagesState(
      target.externalSessionId,
      [{ id: "active", role: "assistant", content: `Active reply ${version}`, timestamp }],
      version,
    ),
  });
  const { result, rerender, queryClient, cleanup } = renderTranscript({
    initialSession: active(0),
    links: [acceptedLink],
    readSessionHistory: async () => history,
  });
  try {
    await waitFor(() => expect(result.current?.messages.items).toHaveLength(history.length + 2));
    const earlier = result.current?.messages.items[0];
    const marker = result.current?.messages.items.at(-2);
    expect(marker?.meta).toMatchObject({ reason: "runtime_handoff", title: "Handoff" });
    rerender(active(1));
    expect(result.current?.messages.items.at(-1)?.content).toBe("Active reply 1");
    expect(result.current?.messages.items[0]).toBe(earlier);
    expect(result.current?.messages.items.at(-2)).toBe(marker);

    history = [{ ...history[0]!, text: "Updated earlier reply" }];
    await act(() => queryClient.invalidateQueries({ queryKey: agentSessionHistoryQueryKeys.all }));
    await waitFor(() =>
      expect(result.current?.messages.items[0]?.content).toBe("Updated earlier reply"),
    );
    expect(result.current?.messages.items.at(-1)?.content).toBe("Active reply 1");
  } finally {
    cleanup();
  }
});

test("skips history read and shows removed-profile notice for removed earlier handoff segment", async () => {
  const timestamp = "2026-11-22T09:00:00.000Z";
  let historyCalls = 0;
  const runtimeStatus = createHostRuntimeStatusContextValue({
    profilesById: {
      "codex-work": {
        id: "codex-work",
        runtimeKind: "codex",
        name: "Work",
        removed: true,
        revision: 2,
        status: null,
      },
      codex: {
        id: "codex",
        runtimeKind: "codex",
        name: "Personal",
        removed: false,
        revision: 1,
        status: null,
      },
    },
  });
  const link: HandoffLink = {
    ...acceptedLink,
    from: {
      runtimeKind: "codex",
      runtimeProfileId: "codex-work",
      workingDirectory: target.workingDirectory,
      externalSessionId: "earlier-work",
    },
    to: {
      runtimeKind: "codex",
      runtimeProfileId: "codex",
      workingDirectory: target.workingDirectory,
      externalSessionId: "active-personal",
    },
    partialHistory: false,
  };
  const activeSession: AgentChatTranscriptSession = {
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "codex",
    workingDirectory: target.workingDirectory,
    externalSessionId: "active-personal",
    activityState: null,
    runtimeStatusMessage: null,
    pendingQuestions: [],
    messages: createSessionMessagesState(
      "active-personal",
      [{ id: "active", role: "assistant", content: "Active personal reply", timestamp }],
      1,
    ),
  };
  const { result, cleanup } = renderTranscript({
    initialSession: activeSession,
    links: [link],
    readSessionHistory: async () => {
      historyCalls += 1;
      return [];
    },
    runtimeStatus,
  });
  try {
    expect(historyCalls).toBe(0);
    const items = result.current?.messages.items ?? [];
    expect(items).toHaveLength(3);
    expect(items[0]?.content).toContain("Work");
    expect(items[0]?.content).toContain("removed");
    expect(items[1]?.content).toBe("Codex · Work to Codex · Personal");
    expect(items[1]?.meta).toMatchObject({
      reason: "runtime_handoff",
      direction: {
        from: "codex",
        to: "codex",
        fromProfileId: "codex-work",
        toProfileId: "codex",
      },
    });
    expect(items[2]?.content).toBe("Active personal reply");
  } finally {
    cleanup();
  }
});

test("defers earlier handoff reads while active session still has unloaded pages and uses bounded remote pages when supported", async () => {
  const timestamp = "2026-11-22T09:00:00.000Z";
  const readSessionHistory = mock(async () => {
    throw new Error("Expected bounded readSessionHistoryPage on compact-pages remote host");
  });
  const readSessionHistoryPage = mock(async (): Promise<AgentSessionHistoryPage> => ({
    messages: [
      { messageId: "earlier-tail", role: "assistant", timestamp, text: "Earlier tail", parts: [] },
    ],
    hasEarlier: true,
    nextBeforeMessageId: "earlier-tail",
    totalMessages: 5000,
  }));
  const makeActive = (hasEarlier: boolean): AgentChatTranscriptSession => ({
    ...target,
    activityState: null,
    runtimeStatusMessage: null,
    pendingQuestions: [],
    historyPagination: {
      hasEarlier,
      nextBeforeMessageId: hasEarlier ? "active" : null,
      loadingEarlier: false,
      earlierError: null,
    },
    messages: createSessionMessagesState(
      target.externalSessionId,
      [{ id: "active", role: "assistant", content: "Active reply", timestamp }],
      hasEarlier ? 0 : 1,
    ),
  });
  const { result, rerender, cleanup } = renderTranscript({
    initialSession: makeActive(true),
    links: [{ ...acceptedLink, partialHistory: false }],
    readSessionHistory,
    readSessionHistoryPage,
    compactHistoryPages: true,
  });
  try {
    expect(result.current?.hasEarlierHandoffSegments).toBe(true);
    expect(readSessionHistoryPage).not.toHaveBeenCalled();

    rerender(makeActive(false));
    await waitFor(() => expect(result.current?.messages.items).toHaveLength(3));
    expect(readSessionHistory).not.toHaveBeenCalled();
    expect(readSessionHistoryPage).toHaveBeenCalledTimes(1);
    expect(readSessionHistoryPage).toHaveBeenCalledWith(
      expect.objectContaining({
        limit: 2000,
        maxBytes: 4 * 1024 * 1024,
        includeSystemPrompt: false,
      }),
    );
    expect(result.current?.messages.items[0]?.content).toBe("Earlier tail");
    expect(result.current?.messages.items[1]?.meta).toMatchObject({
      reason: "runtime_handoff",
      contextNote: "Some earlier context was omitted.",
    });
    expect(result.current?.messages.items[2]?.content).toBe("Active reply");
  } finally {
    cleanup();
  }
});

test("only the runs of its own chat change the transcript", async () => {
  const session: AgentChatTranscriptSession = {
    ...target,
    activityState: null,
    runtimeStatusMessage: null,
    pendingQuestions: [],
    messages: createSessionMessagesState(target.externalSessionId, []),
  };
  const { result, connection, rendered, cleanup } = renderTranscript({
    initialSession: session,
    links: [],
    readSessionHistory: async () => [],
  });
  const report = (sessionId: string) =>
    act(() =>
      subagentLive(connection).observe({
        type: "subagent_run_changed",
        runnerId: TEST_RUNNER_ID,
        workspaceId: chat.workspaceId,
        parent: { kind: "workspace_session", workspaceId: chat.workspaceId, sessionId },
        run: {
          title: "Review",
          subagentId: `child-of-${sessionId}`,
          runId: `run-of-${sessionId}`,
          status: "active",
          startedAt: "2026-03-01T10:00:00Z",
          promptPreview: "Check the change",
          model: {
            runtimeKind: "codex",
            runtimeProfileId: "codex",
            providerId: "openai",
            modelId: "gpt",
          },
          waitingFor: [],
          pendingInput: [],
        },
      }),
    );
  try {
    await act(async () => {});
    rendered.mockClear();
    report("another-chat");
    expect(rendered).not.toHaveBeenCalled();
    report(chat.sessionId);
    expect(result.current?.messages.items).toMatchObject([
      { meta: { kind: "subagent", managed: { subagentId: `child-of-${chat.sessionId}` } } },
    ]);
  } finally {
    cleanup();
  }
});
