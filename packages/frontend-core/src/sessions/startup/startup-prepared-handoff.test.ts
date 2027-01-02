import { afterEach, expect, test } from "bun:test";
import { createLiveSessionSnapshot } from "../../test-support/agent-session-live-fixture";
import {
  type AgentSessionLiveEnvelope,
  NO_PROJECT_WORKSPACE_ID,
  type StartupOperationSnapshot,
} from "@openducktor/contracts";
import { workspaceQueryKeys } from "../../queries/workspace-keys";
import { UNUSED_NO_PROJECT_WORKSPACE } from "../../workspaces/workspace-functions";
import { QueryClient } from "@tanstack/react-query";
import {
  adoptStartupPreparedHandoff,
  hasStartupPreparedHandoff,
  isStartupPreparedHandoffCurrent,
  observeStartupPreparation,
  registerStartupLiveSource,
  releaseStartupPreparationAttempt,
  releaseStartupPreparations,
  releaseStartupPreparationCheckout,
} from "./startup-prepared-handoff";
import { hostRuntimeStatusQueryKeys } from "../../queries/host-runtime-status";
import type { HostStatusSnapshot } from "../../types/diagnostics";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";

const scope = { runnerId: TEST_RUNNER_ID, workspaceId: "workspace" };
const ref = {
  ...scope,
  runtimeKind: "codex" as const,
  workingDirectory: "/repo",
  externalSessionId: "session",
};
const live = createLiveSessionSnapshot(ref, { startedAt: "2026-10-26T00:00:00.000Z" });
const progress = (): StartupOperationSnapshot => ({
  context: { startupAttemptId: "attempt", operationId: "operation" },
  hostInstanceId: "host",
  workspaceId: "workspace",
  revision: 1,
  scope: { kind: "task", taskId: "task", role: "build" },
  phase: "completed",
  steps: [],
  ownership: { state: "not_saved" },
  prepared: { ref, runtimeId: "runtime", liveStateSequence: 10 },
});
const clients: QueryClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) {
    releaseStartupPreparations(client);
    client.clear();
  }
});

async function setup() {
  const client = new QueryClient();
  clients.push(client);
  let receive: (envelope: AgentSessionLiveEnvelope) => void = () => {
    throw new Error("Not observed");
  };
  registerStartupLiveSource(client, {
    observeWorkspace: () => {
      throw new Error("Unexpected activity owner");
    },
    observeAgentSessionLive: async (_input, listener) => {
      receive = listener;
      listener({
        type: "snapshot",
        ...scope,
        sequence: 5,
        sessions: [],
        messageQueues: [],
      });
      return () => {};
    },
  });
  await observeStartupPreparation(client, scope, "attempt");
  return { client, send: (envelope: AgentSessionLiveEnvelope) => receive(envelope) };
}

const runtimeStatus = (runtimeId: string, revision: number): HostStatusSnapshot => ({
  hostInstanceId: "host",
  mcpBridge: null,
  runtimes: [
    {
      kind: "codex",
      enabled: true,
      configuredExecutablePath: "codex",
      effectiveExecutablePath: "codex",
      version: null,
      state: "ready",
      trigger: null,
      runtimeId,
      startedAt: live.startedAt,
      updatedAt: live.startedAt,
      failure: null,
      revision,
    },
  ],
});

test("a new submission can observe the repository after an initial connection failure", async () => {
  const client = new QueryClient();
  clients.push(client);
  let observations = 0;
  let stops = 0;
  registerStartupLiveSource(client, {
    observeWorkspace: () => () => {},
    observeAgentSessionLive: async (_input, listener) => {
      observations += 1;
      if (observations === 1) throw new Error("Connection unavailable");
      listener({ type: "session_upsert", sequence: 10, session: live });
      return () => {
        stops += 1;
      };
    },
  });
  await expect(observeStartupPreparation(client, scope, "failed-attempt")).rejects.toThrow(
    "Connection unavailable",
  );
  expect(observations).toBe(1);
  releaseStartupPreparationAttempt(client, "failed-attempt");
  await observeStartupPreparation(client, scope, "attempt");
  await adoptStartupPreparedHandoff(client, progress());
  expect(observations).toBe(2);
  expect(isStartupPreparedHandoffCurrent(client, "attempt", progress().prepared!)).toBe(true);
  releaseStartupPreparations(client);
  expect(stops).toBe(1);
});

test("an old observation failure preserves a replacement for the same repository", async () => {
  const client = new QueryClient();
  clients.push(client);
  const firstReadiness = Promise.withResolvers<() => void>();
  let observations = 0;
  registerStartupLiveSource(client, {
    observeWorkspace: () => () => {},
    observeAgentSessionLive: async (_input, listener) => {
      observations += 1;
      if (observations === 1) return firstReadiness.promise;
      listener({ type: "session_upsert", sequence: 10, session: live });
      return () => {};
    },
  });
  const failedObservation = observeStartupPreparation(client, scope, "failed-attempt").catch(
    (cause: unknown) => cause,
  );
  releaseStartupPreparationCheckout(client, scope);
  await observeStartupPreparation(client, scope, "attempt");
  firstReadiness.reject(new Error("Connection unavailable"));
  expect(await failedObservation).toMatchObject({ message: "Connection unavailable" });
  await adoptStartupPreparedHandoff(client, progress());
  expect(observations).toBe(2);
  expect(isStartupPreparedHandoffCurrent(client, "attempt", progress().prepared!)).toBe(true);
});

test.each(["continuous", "gap", "removed", "runtime"] as const)(
  "a newer receipt for the same session preserves only valid attempts after %s coverage",
  async (change) => {
    const h = await setup();
    h.client.setQueryData(
      hostRuntimeStatusQueryKeys.snapshot(TEST_RUNNER_ID),
      runtimeStatus("runtime", 1),
    );
    const old = progress();
    h.send({ type: "session_upsert", sequence: 10, session: live });
    await adoptStartupPreparedHandoff(h.client, old);
    expect(isStartupPreparedHandoffCurrent(h.client, "attempt", old.prepared!)).toBe(true);
    if (change === "gap")
      h.send({
        type: "snapshot",
        ...scope,
        sequence: 11,
        sessions: [live],
        messageQueues: [],
        historyReplayGap: true,
      });
    else if (change === "removed") h.send({ type: "session_removed", sequence: 11, ref });
    else if (change === "runtime")
      h.client.setQueryData(
        hostRuntimeStatusQueryKeys.snapshot(TEST_RUNNER_ID),
        runtimeStatus("replacement", 2),
      );
    await observeStartupPreparation(h.client, scope, "new-attempt");
    h.send({ type: "session_upsert", sequence: 12, session: live });
    const next: StartupOperationSnapshot = {
      ...progress(),
      context: { startupAttemptId: "new-attempt", operationId: "new-operation" },
      prepared: {
        ref,
        runtimeId: change === "runtime" ? "replacement" : "runtime",
        liveStateSequence: 12,
      },
    };
    await adoptStartupPreparedHandoff(h.client, next);
    expect(hasStartupPreparedHandoff(h.client, ref)).toBe(true);
    expect(isStartupPreparedHandoffCurrent(h.client, "new-attempt", next.prepared!)).toBe(true);
    expect(isStartupPreparedHandoffCurrent(h.client, "attempt", old.prepared!)).toBe(
      change === "continuous",
    );
    releaseStartupPreparationAttempt(h.client, "attempt");
    expect(isStartupPreparedHandoffCurrent(h.client, "attempt", old.prepared!)).toBe(false);
    expect(isStartupPreparedHandoffCurrent(h.client, "new-attempt", next.prepared!)).toBe(true);
  },
);

test("a receipt waits for its target publication and later session activity keeps preparation ready", async () => {
  const h = await setup();
  let settled = false;
  const adopting = adoptStartupPreparedHandoff(h.client, progress()).then(() => {
    settled = true;
  });
  h.send({ type: "session_upsert", sequence: 9, session: live });
  await Promise.resolve();
  expect(settled).toBe(false);
  h.send({ type: "session_upsert", sequence: 10, session: live });
  await adopting;
  expect(hasStartupPreparedHandoff(h.client, ref)).toBe(true);
  h.send({ type: "session_upsert", sequence: 11, session: { ...live, activity: "running" } });
  expect(hasStartupPreparedHandoff(h.client, ref)).toBe(true);
});

test("a covering healthy baseline accepts the prepared target without a native command", async () => {
  const h = await setup();
  h.send({
    type: "snapshot",
    ...scope,
    sequence: 12,
    sessions: [live],
    messageQueues: [],
  });
  await adoptStartupPreparedHandoff(h.client, progress());
  expect(hasStartupPreparedHandoff(h.client, ref)).toBe(true);
});

test.each(["removed", "omitted", "gap"] as const)(
  "late receipt cannot revive preparation after target %s",
  async (change) => {
    const h = await setup();
    h.send({ type: "session_upsert", sequence: 10, session: live });
    if (change === "removed") h.send({ type: "session_removed", sequence: 11, ref });
    else
      h.send({
        type: "snapshot",
        ...scope,
        sequence: 11,
        sessions: change === "gap" ? [live] : [],
        messageQueues: [],
        ...(change === "gap" && { historyReplayGap: true }),
      });
    await expect(adoptStartupPreparedHandoff(h.client, progress())).rejects.toThrow(
      "session start is not confirmed",
    );
    expect(hasStartupPreparedHandoff(h.client, ref)).toBe(false);
  },
);

test("owner release settles a pending handoff and cannot recreate preparation", async () => {
  const h = await setup();
  const adopting = adoptStartupPreparedHandoff(h.client, progress());
  const rejected = adopting.catch((cause: unknown) => cause);
  releaseStartupPreparations(h.client);
  expect(await rejected).toMatchObject({
    message: expect.stringContaining("session start is not confirmed"),
  });
  h.send({ type: "session_upsert", sequence: 10, session: live });
  expect(hasStartupPreparedHandoff(h.client, ref)).toBe(false);
});

test.each(["attempt", "repository", "owner"] as const)(
  "late source readiness cannot restore a released %s observation",
  async (release) => {
    const client = new QueryClient();
    clients.push(client);
    const readiness = Promise.withResolvers<() => void>();
    registerStartupLiveSource(client, {
      observeWorkspace: () => () => {},
      observeAgentSessionLive: async (_input, listener) => {
        listener({ type: "session_upsert", sequence: 10, session: live });
        return readiness.promise;
      },
    });
    const observation = observeStartupPreparation(client, scope, "attempt").catch(
      (cause: unknown) => cause,
    );
    if (release === "attempt") releaseStartupPreparationAttempt(client, "attempt");
    else if (release === "repository") releaseStartupPreparationCheckout(client, scope);
    else releaseStartupPreparations(client);
    readiness.resolve(() => {});
    expect(await observation).toMatchObject({
      message: expect.stringContaining("lost track of the session start"),
    });
    await expect(adoptStartupPreparedHandoff(client, progress())).rejects.toThrow(
      "lost track of the session start",
    );
    expect(hasStartupPreparedHandoff(client, ref)).toBe(false);
  },
);

test("a new observation captures the ready source baseline and runtime", async () => {
  const client = new QueryClient();
  clients.push(client);
  const readiness = Promise.withResolvers<() => void>();
  let receive!: (envelope: AgentSessionLiveEnvelope) => void;
  registerStartupLiveSource(client, {
    observeWorkspace: () => () => {},
    observeAgentSessionLive: async (_input, listener) => {
      receive = listener;
      return readiness.promise;
    },
  });
  client.setQueryData(
    hostRuntimeStatusQueryKeys.snapshot(TEST_RUNNER_ID),
    runtimeStatus("old-runtime", 1),
  );
  const observation = observeStartupPreparation(client, scope, "attempt");
  receive({
    type: "snapshot",
    ...scope,
    sequence: 10,
    sessions: [live],
    messageQueues: [],
    historyReplayGap: true,
  });
  client.setQueryData(
    hostRuntimeStatusQueryKeys.snapshot(TEST_RUNNER_ID),
    runtimeStatus("runtime", 2),
  );
  readiness.resolve(() => {});
  await observation;
  await adoptStartupPreparedHandoff(client, progress());
  expect(isStartupPreparedHandoffCurrent(client, "attempt", progress().prepared!)).toBe(true);
});

test("an unavailable status read keeps an already confirmed preparation", async () => {
  const h = await setup();
  h.send({ type: "session_upsert", sequence: 10, session: live });
  await adoptStartupPreparedHandoff(h.client, progress());
  h.send({
    type: "snapshot",
    ...scope,
    sequence: 11,
    sessions: [{ ...live, statusUnavailableReason: "Status read failed" }],
    messageQueues: [],
  });
  expect(hasStartupPreparedHandoff(h.client, ref)).toBe(true);
});

test("cold runtime start during preparation confirms the handoff", async () => {
  const h = await setup();
  h.client.setQueryData(hostRuntimeStatusQueryKeys.snapshot(TEST_RUNNER_ID), {
    ...runtimeStatus("runtime", 1),
    runtimes: [
      {
        ...runtimeStatus("runtime", 1).runtimes[0]!,
        state: "starting",
        runtimeId: null,
      },
    ],
  });
  await observeStartupPreparation(h.client, scope, "cold-start");
  h.client.setQueryData(
    hostRuntimeStatusQueryKeys.snapshot(TEST_RUNNER_ID),
    runtimeStatus("runtime", 2),
  );
  h.send({ type: "session_upsert", sequence: 10, session: live });
  const cold = {
    ...progress(),
    context: { startupAttemptId: "cold-start", operationId: "cold-op" },
  };
  await adoptStartupPreparedHandoff(h.client, cold);
  expect(isStartupPreparedHandoffCurrent(h.client, "cold-start", cold.prepared!)).toBe(true);
});

test("a replay gap before the prepared handoff sequence still confirms once the session arrives", async () => {
  const h = await setup();
  h.send({
    type: "snapshot",
    ...scope,
    sequence: 8,
    sessions: [],
    messageQueues: [],
    historyReplayGap: true,
  });
  h.send({ type: "session_upsert", sequence: 10, session: live });
  await adoptStartupPreparedHandoff(h.client, progress());
  expect(isStartupPreparedHandoffCurrent(h.client, "attempt", progress().prepared!)).toBe(true);
});

test("the first launch of No project does not wait for the stream that it creates", async () => {
  const client = new QueryClient();
  clients.push(client);
  const firstUse = { runnerId: TEST_RUNNER_ID, workspaceId: NO_PROJECT_WORKSPACE_ID };
  const session = { ...live, ref: { ...ref, ...firstUse } };
  const opened = Promise.withResolvers<(envelope: AgentSessionLiveEnvelope) => void>();
  registerStartupLiveSource(client, {
    observeWorkspace: () => () => {},
    observeAgentSessionLive: async (_input, listener) => {
      (await openStream.promise)(listener);
      return () => {};
    },
  });
  const openStream =
    Promise.withResolvers<(listener: (envelope: AgentSessionLiveEnvelope) => void) => void>();
  await observeStartupPreparation(client, firstUse, "attempt");

  const adoption = adoptStartupPreparedHandoff(client, {
    ...progress(),
    workspaceId: NO_PROJECT_WORKSPACE_ID,
    prepared: { ref: session.ref, runtimeId: "runtime", liveStateSequence: 10 },
  });
  // The launch created the workspace, so its stream opens now.
  openStream.resolve(opened.resolve);
  (await opened.promise)({
    type: "snapshot",
    ...firstUse,
    sequence: 10,
    sessions: [session],
    messageQueues: [],
  });
  await adoption;
  expect(hasStartupPreparedHandoff(client, session.ref)).toBe(true);
});

test("a later launch of No project waits for its stream", async () => {
  const client = new QueryClient();
  clients.push(client);
  client.setQueryData(workspaceQueryKeys.list(), [UNUSED_NO_PROJECT_WORKSPACE]);
  registerStartupLiveSource(client, {
    observeWorkspace: () => () => {},
    observeAgentSessionLive: async () => {
      throw new Error("Connection unavailable");
    },
  });
  await expect(
    observeStartupPreparation(
      client,
      { runnerId: TEST_RUNNER_ID, workspaceId: NO_PROJECT_WORKSPACE_ID },
      "attempt",
    ),
  ).rejects.toThrow("Connection unavailable");
});
