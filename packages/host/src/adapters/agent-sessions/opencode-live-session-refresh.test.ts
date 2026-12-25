import { expect, test } from "bun:test";
import type {
  OpencodeKeptSession,
  OpencodeRuntimeSnapshotRead,
  OpencodeRuntimeSnapshotSource,
} from "@openducktor/adapters-opencode-sdk";
import type { AgentSessionAuthorizedRoot } from "@openducktor/contracts";
import { Effect } from "effect";
import type { AgentSessionLiveAdapterChange } from "../../ports/agent-session-live-adapter-port";
import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";
import {
  createLifecycle,
  createRuntimeHarness,
  createTestOpenCodeLiveSessionAdapterPreparer,
  ref,
  runtime,
} from "./opencode-live-session-adapter.test-support";

const workspace = { runnerId: ref.runnerId, workspaceId: ref.workspaceId };
const sessionScope = { kind: "repository" as const, workspaceId: ref.workspaceId };

const source = (
  externalSessionId: string,
  input: Partial<OpencodeRuntimeSnapshotSource> = {},
): OpencodeRuntimeSnapshotSource => ({
  ...ref,
  externalSessionId,
  sessionAssociation: sessionScope,
  title: `Title of ${externalSessionId}`,
  startedAt: "2026-07-16T10:00:00.000Z",
  runtimeActivity: "idle",
  pendingApprovals: [],
  pendingQuestions: [],
  ...input,
});
const kept = (
  externalSessionId: string,
  input: Partial<OpencodeKeptSession> = {},
): OpencodeKeptSession => ({
  ...workspace,
  externalSessionId,
  workingDirectory: ref.workingDirectory,
  title: `Title of ${externalSessionId}`,
  queuedMessages: [],
  ...input,
});
const approval = {
  requestId: "permission_native",
  requestType: "file_change" as const,
  title: "Edit a file",
};

/** An adapter whose native reads return the listed results in order. */
const prepareRefresh = async (
  reads: OpencodeRuntimeSnapshotRead[],
  beforeResult: () => Promise<void> = async () => undefined,
) => {
  const shown: string[][] = [];
  const changes: AgentSessionLiveAdapterChange[] = [];
  const harness = createRuntimeHarness({
    readSessionSources: async (_workspace, _roots, sessions) => {
      shown.push(
        [...(sessions ?? [])].map(([id, { running, approvals }]) =>
          [id, ...(running ? ["runs"] : []), ...approvals].join(" "),
        ),
      );
      const read = reads.shift();
      if (!read) throw new Error("Unexpected native read");
      await beforeResult();
      return read;
    },
  });
  const prepared = await Effect.runPromise(
    createTestOpenCodeLiveSessionAdapterPreparer({
      resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
      liveSessionLifecycle: createLifecycle(changes),
      prepareRuntime: harness.prepareRuntime,
    })(runtime),
  );
  await Effect.runPromise(prepared.startForwarding());
  const { adapter } = prepared;
  return {
    adapter,
    changes,
    shown,
    emit: harness.emit,
    refresh: (...ids: string[]) => {
      const roots: AgentSessionAuthorizedRoot[] = ids.map((externalSessionId) => ({
        ...ref,
        externalSessionId,
        sessionScope,
      }));
      return Effect.runPromise(adapter.refreshSnapshots!(workspace, roots));
    },
    /** The read of an import has no roots. */
    refreshAfterImport: () => Effect.runPromise(adapter.refreshSnapshots!(workspace)),
    sessions: async () =>
      new Map(
        (await Effect.runPromise(adapter.listSnapshots())).map(
          (snapshot) => [snapshot.ref.externalSessionId, snapshot] as const,
        ),
      ),
    release: () => Effect.runPromise(adapter.releaseRuntime()),
  };
};

test("keeps the snapshots and the queues of the roots that a refresh did not read", async () => {
  const native = await prepareRefresh([
    {
      sources: [
        source("root", { runtimeActivity: "running" }),
        source("child", { parentExternalSessionId: "root" }),
        source("other"),
      ],
      failures: [],
    },
    {
      sources: [source("new")],
      failures: [],
      kept: [
        kept("root", { title: "Generated title" }),
        kept("child", {
          queuedMessages: [
            {
              type: "user_message",
              externalSessionId: "child",
              timestamp: "2026-07-16T10:00:00.000Z",
              messageId: "msg_parked",
              message: "Keep queued",
              parts: [{ kind: "text", text: "Keep queued" }],
              state: "queued",
            },
          ],
        }),
      ],
    },
  ]);
  try {
    await native.refresh("root", "other");
    native.changes.length = 0;
    await native.refresh("root", "new");
    expect(native.shown).toEqual([[], ["root runs", "child", "other"]]);
    // `other` left the saved list.
    expect([...(await native.sessions()).keys()]).toEqual(["root", "child", "new"]);
    expect((await native.sessions()).get("root")).toMatchObject({
      title: "Generated title",
      activity: "running",
    });
    expect(native.changes).toMatchObject([
      { type: "session_removed", ref: { externalSessionId: "other" } },
      { type: "session_upsert", snapshot: { title: "Generated title" } },
      {
        type: "transcript_event",
        provenance: "baseline",
        event: {
          messageId: "msg_parked",
          state: "queued",
          sessionRef: { ...ref, externalSessionId: "child" },
        },
      },
      { type: "session_upsert", snapshot: { ref: { externalSessionId: "new" } } },
    ]);
  } finally {
    await native.release();
  }
});

test("removes the children of a root that left the saved list", async () => {
  const native = await prepareRefresh([
    {
      sources: [
        source("root"),
        source("child", { parentExternalSessionId: "root" }),
        source("other"),
      ],
      failures: [],
    },
    { sources: [], failures: [], kept: [kept("other")] },
  ]);
  try {
    await native.refresh("root", "other");
    await native.refresh("other");
    expect([...(await native.sessions()).keys()]).toEqual(["other"]);
  } finally {
    await native.release();
  }
});

test("applies an event of a new session after the source that its read returned", async () => {
  const reading = Promise.withResolvers<void>();
  const finishRead = Promise.withResolvers<void>();
  const native = await prepareRefresh(
    [
      { sources: [source("new")], failures: [] },
      { sources: [source("new", { pendingApprovals: [approval] })], failures: [] },
    ],
    () => {
      reading.resolve();
      return finishRead.promise;
    },
  );
  try {
    const refreshing = native.refresh("new");
    await reading.promise;
    // The read did not include this approval, so its event is the only report of it.
    const approving = native.emit({
      type: "session_event",
      externalSessionId: "new",
      event: {
        type: "approval_required",
        externalSessionId: "new",
        timestamp: "2026-07-16T10:01:00.000Z",
        ...approval,
      },
    });
    finishRead.resolve();
    await Promise.all([refreshing, approving]);
    const waiting = (await native.sessions()).get("new");
    expect(waiting).toMatchObject({
      activity: "waiting_for_permission",
      pendingApprovals: [{ title: "Edit a file" }],
    });
    await native.refresh("new");
    expect(native.shown).toEqual([[], ["new permission_native"]]);
    expect((await native.sessions()).get("new")).toEqual(waiting!);
  } finally {
    await native.release();
  }
});

test("reads a root again after a child lost its status, until a full read restores it", async () => {
  const sources = [source("root"), source("child", { parentExternalSessionId: "root" })];
  const read = { sources, failures: [] };
  const native = await prepareRefresh([read, read, { ...read, sources: [] }]);
  try {
    await native.refresh("root");
    await native.emit({
      type: "session_fault",
      externalSessionId: "child",
      message: "The child is unreadable.",
      statusUnavailable: true,
    });
    // A later status confirms the activity only. The fault also dropped the pending input.
    await native.emit({
      type: "session_event",
      externalSessionId: "child",
      event: {
        type: "session_status",
        externalSessionId: "child",
        timestamp: "2026-07-16T10:01:00.000Z",
        status: { type: "idle" },
      },
    });
    await native.refresh("root");
    await native.refresh("root");
    expect(native.shown).toEqual([[], ["root"], ["root", "child"]]);
  } finally {
    await native.release();
  }
});

test("reads a root again after its read failed", async () => {
  const native = await prepareRefresh([
    { sources: [source("root")], failures: [] },
    {
      sources: [],
      failures: [
        {
          ...workspace,
          externalSessionId: "root",
          workingDirectory: ref.workingDirectory,
          message: "The directory is missing.",
        },
      ],
    },
    { sources: [source("root")], failures: [] },
  ]);
  try {
    await native.refresh("root");
    await native.refresh("root");
    expect((await native.sessions()).get("root")?.statusUnavailableReason).toContain(
      "The directory is missing.",
    );
    await native.refresh("root");
    expect(native.shown).toEqual([[], ["root"], []]);
    expect((await native.sessions()).get("root")?.statusUnavailableReason).toBeUndefined();
  } finally {
    await native.release();
  }
});

test("reads a started and an imported session with the next refresh", async () => {
  const native = await prepareRefresh([
    { sources: [source("imported")], failures: [] },
    { sources: [source("imported"), source("controlled-session")], failures: [] },
    { sources: [], failures: [], kept: [kept("imported"), kept("controlled-session")] },
  ]);
  try {
    // An import read does not hold back the signals of later events.
    await native.refreshAfterImport();
    await Effect.runPromise(
      native.adapter.startSession({
        ...workspace,
        runtimeKind: "opencode",
        runtimeProfileId: "opencode",
        workingDirectory: ref.workingDirectory,
        sessionScope,
        systemPrompt: "",
      }),
    );
    await native.refresh("imported", "controlled-session");
    await native.refresh("imported", "controlled-session");
    expect(native.shown).toEqual([[], [], ["imported", "controlled-session"]]);
    expect([...(await native.sessions()).keys()]).toEqual(["imported", "controlled-session"]);
  } finally {
    await native.release();
  }
});

test("lets the second of two refreshes keep the root that the first one read", async () => {
  const native = await prepareRefresh([
    { sources: [source("new")], failures: [] },
    { sources: [], failures: [], kept: [kept("new")] },
  ]);
  try {
    await Promise.all([native.refresh("new"), native.refresh("new")]);
    expect(native.shown).toEqual([[], ["new"]]);
    expect([...(await native.sessions()).keys()]).toEqual(["new"]);
  } finally {
    await native.release();
  }
});

test("shows the question of a kept session that also waits for an approval, as a source does", async () => {
  const question = {
    requestId: "form_native",
    questions: [{ header: "Check", question: "Continue?", options: [] }],
  };
  const waiting = source("root", {
    runtimeActivity: "running",
    pendingApprovals: [approval],
    pendingQuestions: [question],
  });
  const native = await prepareRefresh([
    { sources: [source("root", { ...waiting, pendingApprovals: [] })], failures: [] },
    { sources: [], failures: [], kept: [kept("root")] },
    { sources: [waiting], failures: [] },
  ]);
  try {
    await native.refresh("root");
    await native.emit({
      type: "session_event",
      externalSessionId: "root",
      event: {
        type: "approval_required",
        externalSessionId: "root",
        timestamp: "2026-07-16T10:01:00.000Z",
        ...approval,
      },
    });
    await native.refresh("root");
    const refreshed = (await native.sessions()).get("root");
    expect(refreshed?.activity).toBe("waiting_for_question");
    // A full source gives the same snapshot.
    await native.refresh("root");
    expect((await native.sessions()).get("root")).toEqual(refreshed!);
  } finally {
    await native.release();
  }
});
