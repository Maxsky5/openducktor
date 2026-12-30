import { expect, mock, test } from "bun:test";
import type {
  StartupOperationSnapshot,
  StartupOperationContext,
  WorkspaceSession,
} from "@openducktor/contracts";
import type { StartupProgressListener } from "../../connection/host-connection";
import { connectionReconnectedEvent } from "../../recovery/connection-control-events";
import { createTestHostConnection } from "../../test-support/test-client-connection";
import { createStartupAttemptStore, type StartupPresentation } from "./startup-attempt-store";
import { HostInvokeError } from "@openducktor/host-client";
import { canOpenStartupSession } from "./startup-navigation";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { workspaceSessionRecord } from "../../test-support/workspace-session-fixtures";

const origin = {
  workspaceId: "workspace",
  runnerId: TEST_RUNNER_ID,
  scope: { kind: "workspace" as const },
};
const progress = (
  context: StartupOperationContext,
  revision: number,
  extra: Partial<StartupOperationSnapshot> = {},
): StartupOperationSnapshot => ({
  workspaceId: origin.workspaceId,
  scope: origin.scope,
  context,
  hostInstanceId: "host",
  revision,
  phase: "running",
  steps: [],
  ownership: { state: "unknown" },
  ...extra,
});
const savedRecord = (): WorkspaceSession =>
  workspaceSessionRecord("saved", {
    externalSessionId: "native",
    executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
    generatedTitle: null,
  });
const preparedProgress = (
  context: StartupOperationContext,
  revision: number,
): StartupOperationSnapshot =>
  progress(context, revision, {
    phase: "completed",
    ownership: { state: "saved", target: { kind: "workspace", record: savedRecord() } },
    prepared: {
      ref: {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace",
        runtimeKind: "codex",
        externalSessionId: "native",
        workingDirectory: "/repo",
      },
      runtimeId: "runtime",
      liveStateSequence: 1,
    },
  });
const harness = (
  preparation: Parameters<typeof createStartupAttemptStore>[1] = {
    adopt: async () => {},
    isCurrent: () => true,
    release: () => {},
  },
  presentation: StartupPresentation = "dialog",
) => {
  let listener: StartupProgressListener | null = null;
  const { promise: admission, resolve: admit } = Promise.withResolvers<void>();
  const store = createStartupAttemptStore(
    createTestHostConnection({
      subscribeStartupProgress: async (next) => {
        listener = next;
        await admission;
        return () => {};
      },
    }),
    preparation,
  );
  const id = store.begin({
    origin,
    label: "Start chat",
    presentation,
  });
  return {
    store,
    id,
    admit,
    event: (event: Parameters<StartupProgressListener>[0]) => listener?.(event),
  };
};

test("registers feedback before dispatch and keeps command order across a background transfer", async () => {
  const { store, id, admit } = harness();
  let dispatched = false;
  const first = store.operation(id, async (context) => {
    dispatched = true;
    return { startupProgress: progress(context, 2, { phase: "completed" }) };
  });
  expect(store.getAttempt(id)?.status.phase).toBe("submitting");
  expect(dispatched).toBe(false);
  admit();
  await first;
  // Pending workspace sessions can continue in the background and return inline.
  store.continueInBackground(id);
  expect(store.getAttempt(id)?.presentation).toBe("notification");
  store.returnToInline(id);
  expect(store.getAttempt(id)?.presentation).toBe("inline");
  await store.operation(id, async (context) => ({ startupProgress: progress(context, 1) }));
  expect(store.getAttempt(id)?.operations.map((operation) => operation.phase)).toEqual([
    "completed",
    "running",
  ]);
  store.dispose();
});

test("claims repair before observation and preserves its saved target when observation fails", async () => {
  const { store, id, admit } = harness();
  const ownership = {
    state: "saved" as const,
    target: { kind: "workspace" as const, record: savedRecord() },
  };
  store.setSaved(id, ownership);
  store.fail(id, "Preparation failed");
  store.setRecoveryActions(id, [{ kind: "repair", label: "Retry preparation", run: () => {} }]);
  const perform = mock(async () => ({}));
  const observation = mock(async () => {
    throw new Error("Reopen the workspace to observe session progress.");
  });
  const command = store.operation(id, perform, { beforeDispatch: observation });
  expect(store.getAttempt(id)?.status).toEqual({ phase: "submitting" });
  expect(store.getAttempt(id)?.recoveryActions).toBeUndefined();
  expect(observation).not.toHaveBeenCalled();
  admit();
  const failure = await command.catch((cause: unknown) => cause);
  expect(failure).toMatchObject({ message: "Reopen the workspace to observe session progress." });
  expect(perform).not.toHaveBeenCalled();
  expect(store.getAttempt(id)?.ownership).toEqual(ownership);
  expect(store.getAttempt(id)?.status).toEqual({ phase: "failed" });
  store.dispose();
});

test.each(["release", "dispose"] as const)(
  "%s during observation blocks repair dispatch and retains no attempt",
  async (release) => {
    const { store, id, admit } = harness();
    const observation = Promise.withResolvers<void>();
    const beforeDispatch = mock(() => observation.promise);
    const perform = mock(async () => ({}));
    const command = store
      .operation(id, perform, { beforeDispatch })
      .catch((cause: unknown) => cause);
    admit();
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(beforeDispatch).toHaveBeenCalledTimes(1);
      store[release](id);
      observation.resolve();
      expect(await command).toMatchObject({
        message: "The connection changed during the session start.",
      });
      expect(perform).not.toHaveBeenCalled();
      expect(store.getSnapshot()).toEqual([]);
    } finally {
      observation.resolve();
      await command;
      store.dispose();
    }
  },
);

test("reconnect keeps outstanding work running on the same host and host replacement releases it", async () => {
  const { store, id, admit, event } = harness();
  let context!: StartupOperationContext;
  const command = store.operation(id, async (captured) => {
    context = captured;
    return { startupProgress: progress(captured, 2) };
  });
  admit();
  await command;
  await event(
    connectionReconnectedEvent(true, { missedEventNames: ["startup"], hostChanged: false }),
  );
  expect(store.getAttempt(id)?.status).toEqual({ phase: "running" });
  await event({ channel: "openducktor://session-startup-progress", payload: progress(context, 3) });
  expect(store.getAttempt(id)?.status).toEqual({ phase: "running" });
  await event(connectionReconnectedEvent(false, { missedEventNames: [], hostChanged: true }));
  await event({ channel: "openducktor://session-startup-progress", payload: progress(context, 4) });
  expect(store.getSnapshot()).toEqual([]);
  store.dispose();
});

test("retains typed partial ownership after a lost event and never downgrades a saved record", async () => {
  const { store, id, admit, event } = harness();
  const record = { ...savedRecord(), externalSessionId: null };
  let createContext!: StartupOperationContext;
  const command = store.operation(id, async (context) => {
    createContext = context;
    throw new HostInvokeError("Preparation failed", {
      kind: "session_startup",
      startupProgress: progress(context, 2, {
        phase: "failed",
        ownership: { state: "saved", target: { kind: "workspace", record } },
      }),
    });
  });
  admit();
  try {
    await command;
  } catch {
    /* The retained trace owns this expected failure. */
  }
  expect(store.getAttempt(id)?.ownership).toEqual({
    state: "saved",
    target: { kind: "workspace", record },
  });
  await store.operation(id, async (context) => ({
    startupProgress: progress(context, 1, {
      phase: "failed",
      ownership: { state: "not_saved" },
    }),
  }));
  expect(store.getAttempt(id)?.ownership.state).toBe("saved");
  const preparedRecord = { ...record, externalSessionId: "native" };
  await store.operation(id, async (context) => ({
    startupProgress: progress(context, 1, {
      phase: "running",
      ownership: { state: "saved", target: { kind: "workspace", record: preparedRecord } },
    }),
  }));
  await event({
    channel: "openducktor://session-startup-progress",
    payload: progress(createContext, 3, {
      phase: "completed",
      ownership: { state: "saved", target: { kind: "workspace", record } },
    }),
  });
  expect(store.getAttempt(id)?.ownership).toEqual({
    state: "saved",
    target: { kind: "workspace", record: preparedRecord },
  });
  store.dispose();
});

test("records one absolute success deadline and drops expired feedback after hidden time", async () => {
  const { store, id, admit } = harness(undefined, "notification");
  const command = store.operation(id, async (context) => ({
    startupProgress: preparedProgress(context, 1),
  }));
  admit();
  await command;
  await store.complete(id);
  const deadline = store.getAttempt(id)!.status.successExpiresAt!;
  await store.complete(id);
  expect(store.getAttempt(id)?.status.successExpiresAt).toBe(deadline);
  store.expireSuccess(deadline - 1);
  expect(store.getAttempt(id)).not.toBeNull();
  store.expireSuccess(deadline + 20_000);
  expect(store.getAttempt(id)).toBeNull();
  store.dispose();
});

test("a closed toast of a pending start hides until the start ends or returns inline", async () => {
  const { store, id, admit } = harness(undefined, "notification");
  const command = store.operation(id, async (context) => ({
    startupProgress: progress(context, 1),
  }));
  admit();
  await command;
  store.dismiss(id);
  expect(store.getAttempt(id)).toMatchObject({ presentation: "notification", toastHidden: true });
  store.returnToInline(id);
  expect(store.getAttempt(id)?.toastHidden).toBeUndefined();
  store.continueInBackground(id);
  store.dismiss(id);
  store.fail(id, "The runtime did not start.");
  expect(store.getAttempt(id)?.status.phase).toBe("failed");
  expect(store.getAttempt(id)?.toastHidden).toBeUndefined();
  store.dismiss(id);
  expect(store.getAttempt(id)).toBeNull();
  store.dispose();
});

test("a hidden toast shows again when its start fails without recovery, and then closes for good", async () => {
  const { store, id, admit } = harness(undefined, "notification");
  const command = store.operation(id, async (context) => ({
    startupProgress: progress(context, 1),
  }));
  admit();
  await command;
  store.dismiss(id);
  expect(store.getAttempt(id)?.toastHidden).toBe(true);
  store.fail(id, "The reply was lost.", false);
  expect(store.getAttempt(id)).toMatchObject({
    status: { phase: "failed" },
    recoveryBlocked: true,
  });
  expect(store.getAttempt(id)?.toastHidden).toBeUndefined();
  store.dismiss(id);
  expect(store.getAttempt(id)).toBeNull();
  store.dispose();
});

test("adoption failure ends the attempt so late running/completed events keep it failed, dismiss releases it, and leaving inline never resurrects a toast", async () => {
  const { store, id, admit, event } = harness(
    {
      adopt: async () => {
        throw new Error(
          "The session start is not confirmed. Check the session before you start it again.",
        );
      },
      isCurrent: () => false,
      release: () => {},
    },
    "notification",
  );
  const command = store.operation(id, async (captured) => {
    await event({
      channel: "openducktor://session-startup-progress",
      payload: { ...preparedProgress(captured, 1), phase: "running" },
    });
    await Promise.resolve();
    await event({
      channel: "openducktor://session-startup-progress",
      payload: { ...preparedProgress(captured, 2), phase: "running" },
    });
    return { startupProgress: preparedProgress(captured, 3) };
  });
  admit();
  await command;
  await store.complete(id);
  expect(store.getAttempt(id)).toMatchObject({
    status: { phase: "failed" },
    recoveryBlocked: true,
    error: "The session start is not confirmed. Check the session before you start it again.",
  });
  expect(canOpenStartupSession(store.getAttempt(id))).toBe(true);
  const releaseInline = store.attachInlineView(id, { returnFromNotification: true });
  releaseInline();
  await Promise.resolve();
  expect(store.getAttempt(id)?.presentation).toBe("inline");
  store.dismiss(id);
  expect(store.getAttempt(id)).toBeNull();
  store.dispose();
});

test("late pre-save snapshots cannot reopen or downgrade ownership/instruction on a recovery-blocked failure", async () => {
  const { store, id, admit, event } = harness();
  let context!: StartupOperationContext;
  const failed = store.operation(id, async (captured) => {
    context = captured;
    await event({
      channel: "openducktor://session-startup-progress",
      payload: progress(captured, 1, {
        ownership: { state: "not_saved" },
        instruction: { state: "submitting" },
      }),
    });
    throw new Error("Connection lost");
  });
  admit();
  await failed.catch(() => {});
  expect(store.getAttempt(id)).toMatchObject({
    status: { phase: "failed" },
    recoveryBlocked: true,
    ownership: { state: "unknown" },
  });
  await event({
    channel: "openducktor://session-startup-progress",
    payload: progress(context, 2, {
      phase: "running",
      ownership: { state: "not_saved" },
      instruction: { state: "not_sent" },
    }),
  });
  expect(store.getAttempt(id)).toMatchObject({
    status: { phase: "failed" },
    recoveryBlocked: true,
    ownership: { state: "unknown" },
  });
  expect(store.getAttempt(id)?.instruction?.state).not.toBe("not_sent");
  store.dispose();
});

test("client completion waits for one owned adoption and automatic handoff requires current evidence", async () => {
  const prepared = Promise.withResolvers<void>();
  let current = true;
  const adopt = mock(() => prepared.promise);
  const { store, id, admit, event } = harness({
    adopt,
    isCurrent: () => current,
    release: () => {},
  });
  try {
    let context!: StartupOperationContext;
    const command = store.operation(id, async (captured) => {
      context = captured;
      return { startupProgress: preparedProgress(captured, 1) };
    });
    admit();
    await command;
    const completion = store.complete(id);
    expect(store.isReadyForHandoff(id)).toBe(false);
    store.setWarning(id, "Session updates could not sync.");
    await event({
      channel: "openducktor://session-startup-progress",
      payload: preparedProgress(context, 2),
    });
    expect(adopt).toHaveBeenCalledTimes(1);
    prepared.resolve();
    await completion;
    expect(store.isReadyForHandoff(id)).toBe(true);
    expect(store.getAttempt(id)?.error).toBe("Session updates could not sync.");
    current = false;
    expect(store.isReadyForHandoff(id)).toBe(false);
  } finally {
    prepared.resolve();
    store.dispose();
  }
});

test("an older adoption failure cannot settle or invalidate a newer operation", async () => {
  const prepared = Promise.withResolvers<void>();
  const { store, id, admit } = harness({
    adopt: () => prepared.promise,
    isCurrent: () => false,
    release: () => {},
  });
  try {
    const first = store.operation(id, async (context) => ({
      startupProgress: { ...preparedProgress(context, 1), phase: "failed" as const },
    }));
    admit();
    await first;
    const oldCompletion = store.complete(id);
    await store.operation(id, async (context) => ({
      startupProgress: progress(context, 1, { phase: "waiting" }),
    }));
    prepared.reject(new Error("Old observation released."));
    await oldCompletion;
    expect(store.getAttempt(id)?.status).toMatchObject({
      phase: "waiting",
    });
    expect(store.getAttempt(id)?.error).toBeUndefined();
    expect(store.isReadyForHandoff(id)).toBe(false);
  } finally {
    prepared.resolve();
    store.dispose();
  }
});

test("late action results stay in their old operation without changing a running repair", async () => {
  const { store, id, admit, event } = harness();
  try {
    let oldContext!: StartupOperationContext;
    const failed = store.operation(id, async (context) => {
      oldContext = context;
      return { startupProgress: { ...preparedProgress(context, 1), phase: "failed" as const } };
    });
    admit();
    await failed;
    let repairContext!: StartupOperationContext;
    await store.operation(id, async (context) => {
      repairContext = context;
      const next = preparedProgress(context, 1);
      return {
        startupProgress: {
          ...next,
          phase: "running" as const,
          prepared: { ...next.prepared!, liveStateSequence: 2 },
        },
      };
    });
    const old = preparedProgress(oldContext, 2);
    old.phase = "failed";
    old.steps = [
      {
        id: "install",
        label: "Install dependencies",
        state: "failed",
        details: [],
        action: {
          actionId: "install",
          command: "bun install",
          waitBeforeAgentStart: false,
          result: { type: "exited", exitCode: 1, signal: null, outputTail: ["Install failed."] },
        },
        failure: {
          stage: "install",
          code: "exit",
          message: "Install failed.",
          nextAction: "Fix the command.",
        },
      },
    ];
    await event({ channel: "openducktor://session-startup-progress", payload: old });
    const current = store.getAttempt(id);
    expect(current?.status).toMatchObject({ phase: "running" });
    expect(current?.prepared?.liveStateSequence).toBe(2);
    expect(current?.error).toBeUndefined();
    expect(canOpenStartupSession(current)).toBe(false);
    expect(current?.operations.map((operation) => operation.context.operationId)).toEqual([
      oldContext.operationId,
      repairContext.operationId,
    ]);
    expect(current?.operations[0]?.steps[0]?.action?.result).toMatchObject({
      type: "exited",
      exitCode: 1,
    });
  } finally {
    store.dispose();
  }
});

test("attachInlineView shares inline ownership across handoffs, backgrounds pending leaves, and releases clean ready leaves", async () => {
  const { store, id } = harness(undefined, "inline");
  try {
    const releaseFirst = store.attachInlineView(id);
    releaseFirst();
    const releaseSecond = store.attachInlineView(id);
    await Promise.resolve();
    expect(store.getAttempt(id)?.presentation).toBe("inline");

    releaseSecond({ suppressBackground: true });
    await Promise.resolve();
    expect(store.getAttempt(id)?.presentation).toBe("inline");

    const releaseThird = store.attachInlineView(id);
    releaseThird();
    await Promise.resolve();
    expect(store.getAttempt(id)?.presentation).toBe("notification");

    const releaseReturned = store.attachInlineView(id, { returnFromNotification: true });
    expect(store.getAttempt(id)?.presentation).toBe("inline");
    releaseReturned({ suppressBackground: true });
  } finally {
    store.dispose();
  }
});

test("rejected operation preserves cause error when a settled failed snapshot carried no step failure", async () => {
  const { store, id, admit, event } = harness();
  try {
    const command = store.operation(id, async (context) => {
      await event({
        channel: "openducktor://session-startup-progress",
        payload: {
          ...progress(context, 1),
          phase: "failed",
          steps: [{ id: "prepare", label: "Start session", state: "not_run", details: [] }],
        },
      });
      throw new Error("Target branch origin/ephemeral no longer exists on remote origin.");
    });
    admit();
    await expect(command).rejects.toThrow(
      "Target branch origin/ephemeral no longer exists on remote origin.",
    );
    expect(store.getAttempt(id)).toMatchObject({
      status: { phase: "failed" },
      error: "Target branch origin/ephemeral no longer exists on remote origin.",
    });
  } finally {
    store.dispose();
  }
});

test("subsequent fail() preserves recoveryBlocked after a failed adoption until a new operation runs", async () => {
  const { store, id, admit } = harness({
    adopt: () => Promise.reject(new Error("Replay gap.")),
    isCurrent: () => false,
    release: () => {},
  });
  try {
    const running = store.operation(id, async (context) => ({
      startupProgress: { ...preparedProgress(context, 1), phase: "failed" as const },
    }));
    admit();
    await running;
    await Promise.resolve();
    expect(store.getAttempt(id)?.recoveryBlocked).toBe(true);

    store.fail(id, "First message failed to send.");
    store.setInstruction(id, { state: "not_sent" });
    store.setRecoveryActions(id, [{ kind: "retry_message", label: "Send again", run: () => {} }]);

    const blocked = store.getAttempt(id);
    expect(blocked?.status).toMatchObject({ phase: "failed" });
    expect(blocked?.recoveryBlocked).toBe(true);
    expect(blocked?.recoveryActions).toBeUndefined();
    expect(store.beginInstructionRetry(id)).toBe(false);

    await store.operation(id, async (context) => ({
      startupProgress: progress(context, 1, { phase: "running" }),
    }));
    expect(store.getAttempt(id)?.recoveryBlocked).toBeUndefined();
  } finally {
    store.dispose();
  }
});
