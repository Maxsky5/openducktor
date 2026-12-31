import { describe, expect, mock, test } from "bun:test";
import type { AgentSessionHistoryMessage, LoadAgentSessionHistoryInput } from "@openducktor/core";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { AgentSessionLiveEnvelope } from "@openducktor/contracts";
import {
  createLiveSessionSnapshot,
  createLiveSnapshotEnvelope,
} from "../test-support/agent-session-live-fixture";
import { getSessionHistoryFreshnessTracker } from "./agent-session-history-freshness-tracker";
import { agentSessionHistoryQueryKeys, sessionHistoryQueryOptions } from "./agent-session-history";
import { TEST_RUNNER_ID, testRunnerWorkspace } from "../test-support/runner-fixture";

const SCOPE = testRunnerWorkspace("workspace-1");
import { formatSessionLink, type SessionAddress } from "@openducktor/contracts";
import {
  sessionDirectoryWorkspaceConnection,
  sessionEntryFixture,
} from "../test-support/session-directory-fixtures";
import { sessionDirectoryQueryKeys } from "./session-directory";

const sessionRefFixture: LoadAgentSessionHistoryInput = {
  ...SCOPE,
  runtimeKind: "opencode",
  workingDirectory: "/repo/worktree",
  externalSessionId: "session-1",
  runtimePolicy: { kind: "opencode" },
};

const historyMessageFixture: AgentSessionHistoryMessage = {
  messageId: "message-1",
  role: "user",
  timestamp: "2026-02-22T12:00:00.000Z",
  text: "Continue the implementation",
  displayParts: [],
  state: "read",
  parts: [],
};

describe("agent session history queries", () => {
  const snapshot = createLiveSessionSnapshot(sessionRefFixture);

  test("reuses current history on reopen and reads again after activity, a gap, or observation teardown", async () => {
    const client = new QueryClient();
    const observation = getSessionHistoryFreshnessTracker(client).observeWorkspace(SCOPE);
    observation.recordEvent(createLiveSnapshotEnvelope({ sessions: [snapshot] }));
    const reader = mock(async () => [{ ...historyMessageFixture }]);
    const options = sessionHistoryQueryOptions(sessionRefFixture, reader, client);
    const reopen = async () => {
      const observer = new QueryObserver(client, options);
      const stop = observer.subscribe(() => {});
      try {
        return await client.fetchQuery(options);
      } finally {
        stop();
      }
    };
    try {
      await reopen();
      await reopen();
      expect(reader).toHaveBeenCalledTimes(1);
      observation.recordEvent({
        type: "session_upsert",
        session: { ...snapshot, title: "Renamed chat" },
      });
      await reopen();
      expect(reader).toHaveBeenCalledTimes(1);
      observation.recordEvent({
        type: "session_upsert",
        session: { ...snapshot, ref: { ...snapshot.ref, externalSessionId: "other" } },
      });
      await reopen();
      expect(reader).toHaveBeenCalledTimes(1);
      observation.recordEvent({
        type: "session_upsert",
        session: { ...snapshot, activity: "running" },
      });
      await reopen();
      expect(reader).toHaveBeenCalledTimes(2);
      observation.recordEvent(
        createLiveSnapshotEnvelope({
          sessions: [snapshot],
          isConnectionSnapshot: true,
          historyReplayGap: true,
        }),
      );
      await reopen();
      expect(reader).toHaveBeenCalledTimes(3);
      observation.close();
      await reopen();
      await reopen();
      expect(reader).toHaveBeenCalledTimes(5);
    } finally {
      observation.close();
      client.clear();
    }
  });

  test("resets histories after a repeated connection snapshot, not after a host refresh snapshot", () => {
    const client = new QueryClient();
    const freshnessTracker = getSessionHistoryFreshnessTracker(client);
    const resets: string[] = [];
    const unsubscribe = freshnessTracker.subscribeWorkspaceResets((scope) =>
      resets.push(scope.workspaceId),
    );
    const observation = freshnessTracker.observeWorkspace(SCOPE);
    try {
      observation.recordEvent(
        createLiveSnapshotEnvelope({ sessions: [snapshot], isConnectionSnapshot: true }),
      );
      // A host refresh pushes a snapshot on the same stream, so no event before it is missing.
      observation.recordEvent(
        createLiveSnapshotEnvelope({ sessions: [{ ...snapshot, activity: "running" }] }),
      );
      expect(resets).toEqual([]);
      observation.recordEvent(
        createLiveSnapshotEnvelope({ sessions: [snapshot], isConnectionSnapshot: true }),
      );
      expect(resets).toEqual(["workspace-1"]);
    } finally {
      unsubscribe();
      observation.close();
      client.clear();
    }
  });

  test("marks every cached history variant of the changed session stale", () => {
    const client = new QueryClient();
    const history = agentSessionHistoryQueryKeys.history(sessionRefFixture);
    const limited = agentSessionHistoryQueryKeys.history({ ...sessionRefFixture, limit: 5 });
    const otherDirectory = agentSessionHistoryQueryKeys.history({
      ...sessionRefFixture,
      workingDirectory: "/repo/other-worktree",
    });
    const otherRepo = agentSessionHistoryQueryKeys.history({
      ...sessionRefFixture,
      workspaceId: "other",
    });
    client.setQueryData(history, [historyMessageFixture]);
    const observation = getSessionHistoryFreshnessTracker(client).observeWorkspace(SCOPE);
    try {
      expect(client.getQueryState(history)?.isInvalidated).toBe(true);
      observation.recordEvent(createLiveSnapshotEnvelope({ sessions: [snapshot] }));
      for (const key of [history, limited, otherDirectory, otherRepo]) {
        client.setQueryData(key, [historyMessageFixture]);
      }
      client.removeQueries({ queryKey: limited, exact: true });
      client.setQueryData(limited, [historyMessageFixture]);

      observation.recordEvent({
        type: "transcript_event",
        event: {
          type: "assistant_message",
          sessionRef: snapshot.ref,
          externalSessionId: snapshot.ref.externalSessionId,
          timestamp: "2026-02-22T12:00:01.000Z",
          messageId: "live-reply",
          message: "Live reply",
        },
      });

      expect(client.getQueryState(history)?.isInvalidated).toBe(true);
      expect(client.getQueryState(limited)?.isInvalidated).toBe(true);
      expect(client.getQueryState(otherDirectory)?.isInvalidated).toBe(false);
      expect(client.getQueryState(otherRepo)?.isInvalidated).toBe(false);
    } finally {
      observation.close();
      client.clear();
    }
  });

  test("a snapshot of another runner keeps the read version of a session current", () => {
    const client = new QueryClient();
    const freshnessTracker = getSessionHistoryFreshnessTracker(client);
    const remote = { ...SCOPE, runnerId: crypto.randomUUID() };
    const observation = freshnessTracker.observeWorkspace(SCOPE);
    const remoteObservation = freshnessTracker.observeWorkspace(remote);
    const historyProgress = freshnessTracker.createHistoryProgressTracker();
    const local = createLiveSnapshotEnvelope({ sessions: [snapshot] });
    try {
      observation.recordEvent(local);
      historyProgress.recordEvent(local);
      historyProgress.captureReadVersion("workspace-1", snapshot.ref);

      const reconnected = createLiveSnapshotEnvelope({ ...remote, sessions: [] });
      remoteObservation.recordEvent(reconnected);
      historyProgress.recordEvent(reconnected);
      const renamed: AgentSessionLiveEnvelope = {
        type: "session_upsert",
        sequence: 1,
        session: { ...snapshot, title: "Renamed chat" },
      };
      observation.recordEvent(renamed);
      historyProgress.recordEvent(renamed);

      expect(
        freshnessTracker.isCurrent(
          "workspace-1",
          snapshot.ref,
          historyProgress.getVersion(snapshot.ref),
        ),
      ).toBe(true);
    } finally {
      observation.close();
      remoteObservation.close();
      client.clear();
    }
  });

  test.each([
    ["session_upsert", "new-parent"],
    ["session_upsert", undefined],
    ["task_session_records_updated", "new-parent"],
    ["task_session_records_updated", undefined],
  ] as const)(
    "refreshes both ancestor chains for %s with next parent %s",
    async (type, nextParent) => {
      const client = new QueryClient();
      const freshnessTracker = getSessionHistoryFreshnessTracker(client);
      const observation = freshnessTracker.observeWorkspace(SCOPE);
      const session = (externalSessionId: string, parentExternalSessionId?: string) => ({
        ...snapshot,
        ref: {
          runnerId: sessionRefFixture.runnerId,
          workspaceId: sessionRefFixture.workspaceId,
          runtimeKind: sessionRefFixture.runtimeKind,
          workingDirectory: sessionRefFixture.workingDirectory,
          externalSessionId,
        },
        parentExternalSessionId,
      });
      const ancestor = session("ancestor");
      const oldParent = session("old-parent", "ancestor");
      const newParent = session("new-parent", "ancestor");
      const child = session("child", "old-parent");
      const peer = session("peer");
      const initial = createLiveSnapshotEnvelope({
        sessions: [ancestor, oldParent, newParent, child, peer],
      });
      observation.recordEvent(initial);
      const historyProgress = freshnessTracker.createHistoryProgressTracker();
      historyProgress.recordEvent(initial);
      const histories = [oldParent, newParent, ancestor, peer].map((entry) => {
        const reader = mock(async () => [historyMessageFixture]);
        historyProgress.captureReadVersion("workspace-1", entry.ref);
        return {
          ref: entry.ref,
          reader,
          options: sessionHistoryQueryOptions(
            { ...sessionRefFixture, ...entry.ref },
            reader,
            client,
          ),
        };
      });
      const reopen = () => Promise.all(histories.map(({ options }) => client.fetchQuery(options)));
      try {
        await reopen();
        const updated = { ...child, parentExternalSessionId: nextParent };
        const envelope: AgentSessionLiveEnvelope =
          type === "session_upsert"
            ? { type, sequence: 1, session: updated }
            : {
                type,
                runnerId: TEST_RUNNER_ID,
                workspaceId: "workspace-1",
                sequence: 1,
                taskId: "task-1",
                agentSessions: [],
                liveSession: updated,
              };
        observation.recordEvent(envelope);
        for (const { ref } of histories) {
          const affected =
            ref.externalSessionId === "old-parent" ||
            ref.externalSessionId === "ancestor" ||
            ref.externalSessionId === nextParent;
          // A selected attachment that has not applied the update cannot retain these histories.
          expect(
            freshnessTracker.isCurrent("workspace-1", ref, historyProgress.getVersion(ref)),
          ).toBe(!affected);
        }
        await reopen();
        expect(histories.map(({ reader }) => reader.mock.calls.length)).toEqual([
          2,
          nextParent ? 2 : 1,
          2,
          1,
        ]);
        historyProgress.recordEvent(structuredClone(envelope));
        for (const { ref } of histories) {
          expect(
            freshnessTracker.isCurrent("workspace-1", ref, historyProgress.getVersion(ref)),
          ).toBe(true);
        }
        observation.recordEvent({
          type: "transcript_event",
          sequence: 2,
          event: {
            type: "assistant_message",
            sessionRef: child.ref,
            externalSessionId: child.ref.externalSessionId,
            timestamp: "2026-02-22T12:00:01.000Z",
            messageId: "child-message",
            message: "Child update",
          },
        });
        await reopen();
        // Later child updates follow the new lineage and leave the old parent and peer cached.
        expect(histories.map(({ reader }) => reader.mock.calls.length)).toEqual([
          2,
          nextParent ? 3 : 1,
          nextParent ? 3 : 2,
          1,
        ]);
      } finally {
        observation.close();
        client.clear();
      }
    },
  );

  test.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])(
    "does not reuse a raced read with warm cache %s and prior unsequenced fault %s",
    async (warm, priorFault) => {
      const client = new QueryClient();
      const observation = getSessionHistoryFreshnessTracker(client).observeWorkspace(SCOPE);
      observation.recordEvent(createLiveSnapshotEnvelope({ sessions: [snapshot] }));
      const transcript = (sequence: number) =>
        ({
          type: "transcript_event",
          sequence,
          event: {
            type: "assistant_message",
            sessionRef: snapshot.ref,
            externalSessionId: snapshot.ref.externalSessionId,
            timestamp: "2026-02-22T12:00:01.000Z",
            messageId: `live-${sequence}`,
            message: `Live ${sequence}`,
          },
        }) as const;
      if (priorFault) {
        observation.recordEvent(transcript(1));
        observation.recordEvent({
          type: "fault",
          ...SCOPE,
          ref: snapshot.ref,
          message: "Read failed",
        });
      }
      const result = Promise.withResolvers<AgentSessionHistoryMessage[]>();
      const reader = mock(() => result.promise);
      const options = sessionHistoryQueryOptions(sessionRefFixture, reader, client);
      try {
        if (warm) {
          await client.fetchQuery(
            sessionHistoryQueryOptions(sessionRefFixture, async () => [], client),
          );
          await client.invalidateQueries({ queryKey: options.queryKey, refetchType: "none" });
        }
        const pending = client.fetchQuery(options);
        observation.recordEvent(
          priorFault
            ? transcript(2)
            : { type: "session_upsert", session: { ...snapshot, activity: "running" } },
        );
        result.resolve([{ ...historyMessageFixture }]);
        await pending;
        await client.fetchQuery(options);
        expect(reader).toHaveBeenCalledTimes(2);
        await client.fetchQuery(options);
        expect(reader).toHaveBeenCalledTimes(2);
      } finally {
        observation.close();
        client.clear();
      }
    },
  );
  test("deduplicates equal reads while separating result-shaping inputs", async () => {
    const client = new QueryClient();
    const result = Promise.withResolvers<AgentSessionHistoryMessage[]>();
    const reader = mock(() => result.promise);
    const codexInput = (
      sandboxMode: "read-only" | "workspace-write",
    ): LoadAgentSessionHistoryInput => ({
      ...SCOPE,
      runtimeKind: "codex",
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
      runtimePolicy: {
        kind: "codex",
        policy: {
          sandboxMode,
          approvalPolicy: "on-request",
          approvalsReviewer: "auto_review",
          approvalsReviewerApplies: true,
          commandNetworkAccess: true,
        },
      },
    });
    const inputs: LoadAgentSessionHistoryInput[] = [
      sessionRefFixture,
      { ...sessionRefFixture, limit: 5 },
      { ...sessionRefFixture, systemPrompt: "Read only" },
      { ...sessionRefFixture, sessionScope: { kind: "repository", workspaceId: "workspace-1" } },
      codexInput("read-only"),
      codexInput("workspace-write"),
    ];
    const reads = inputs.flatMap((input) => [
      client.fetchQuery(sessionHistoryQueryOptions(input, reader, client)),
      client.fetchQuery(sessionHistoryQueryOptions({ ...input }, reader, client)),
    ]);
    expect(reader).toHaveBeenCalledTimes(inputs.length);
    result.resolve([historyMessageFixture]);
    await Promise.all(reads);
  });
  test("resolves after the directory entries of the sessions that the history names", async () => {
    const address: SessionAddress = {
      workspaceId: "ws-1",
      kind: "workspace",
      workspaceSessionId: "chat-1",
    };
    const entry = sessionEntryFixture(address, "Research chat");
    const { queryClient } = sessionDirectoryWorkspaceConnection("ws-1", [entry]);
    const reply = `See ${formatSessionLink(address)}.`;
    const history: AgentSessionHistoryMessage[] = [
      {
        messageId: "message-2",
        role: "assistant",
        timestamp: "2026-02-22T12:00:01.000Z",
        text: reply,
        parts: [
          { kind: "text", messageId: "message-2", partId: "text-1", text: reply, completed: true },
        ],
      },
    ];

    await queryClient.fetchQuery(
      sessionHistoryQueryOptions(
        { ...sessionRefFixture, sessionScope: { kind: "repository", workspaceId: "ws-1" } },
        async () => history,
        queryClient,
      ),
    );

    expect(
      queryClient.getQueryData(sessionDirectoryQueryKeys.entry("ws-1", entry.sessionId)),
    ).toEqual(entry);
  });
});
