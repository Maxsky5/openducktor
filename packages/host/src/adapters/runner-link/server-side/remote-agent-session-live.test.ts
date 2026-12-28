import { testRunnerLiveDeps } from "../../../test-support/runner-live-deps";
import { afterEach, describe, expect, test } from "bun:test";
import type {
  AcceptedAgentInput,
  AgentSessionControlSendInput,
  AgentSessionLiveEnvelope,
  AgentSessionLiveSnapshot,
} from "@openducktor/contracts";
import type { WithRuntimeSessionScope } from "@openducktor/core";
import { Effect, Fiber } from "effect";
import { sideChatForkFromHistory } from "../../agent-sessions/side-chat-fork";
import { createLiveSessionAdapterRegistry } from "../../agent-sessions/live-session-adapter-registry";
import { createAgentSessionLiveStateService } from "../../../application/agent-sessions/agent-session-live-state-service";
import {
  withStartupProgress,
  type StartupProgressRecorder,
} from "../../../application/agent-sessions/session-startup-progress";
import { HostOperationError, HostValidationError } from "../../../effect/host-errors";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import {
  AgentSessionLiveRegistration,
  type AgentSessionRuntimeAdapterPort,
} from "../../../ports/agent-session-live-adapter-port";
import { unexpectedAgentAssets } from "../../../test-support/agent-asset-test-doubles";
import { unbatchedPublications } from "../../../test-support/live-publication-test-double";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { createTestRuntimeAdmissionGate } from "../../../test-support/runtime-admission-test-gate";
import { unexpectedRuntimeQueries } from "../../../test-support/runtime-query-test-doubles";
import { unexpectedSessionImport } from "../../../test-support/session-import-test-doubles";
import { unexpectedTextGeneration } from "../../../test-support/text-generation-test-doubles";
import { createRemoteAgentSessionLive } from "./remote-agent-session-live";
import { createRemoteRolePolicies } from "./remote-role-policies";
import { createWorkStartGuardRelay } from "./work-start-guard-relay";
import { createInMemoryProcessStartAdmission } from "../../../test-support/in-memory-process-start-admission";

type SendInput = WithRuntimeSessionScope<AgentSessionControlSendInput>;
type Send = AgentSessionRuntimeAdapterPort["sendUserMessage"];

const links: RunnerCoreLink[] = [];

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

const ref = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "opencode" as const,
  workingDirectory: "/repo",
  externalSessionId: "session-1",
};

const snapshot: AgentSessionLiveSnapshot = {
  ref,
  activity: "idle",
  title: "Build session",
  startedAt: "2026-07-16T10:00:00.000Z",
  pendingApprovals: [],
  pendingQuestions: [],
  contextUsage: null,
};

const accepted: AcceptedAgentInput = {
  type: "user_message",
  externalSessionId: ref.externalSessionId,
  timestamp: "2026-07-16T10:02:00.000Z",
  messageId: "message-1",
  message: "Continue",
  parts: [{ kind: "text", text: "Continue" }],
  state: "queued",
};

const sendInput: SendInput = {
  ...ref,
  sessionScope: { kind: "repository", workspaceId: "repo" },
  parts: [{ kind: "text", text: "Continue" }],
  delivery: "new_turn",
};

const unexpected = (name: string) => () => Effect.die(new Error(`Unexpected ${name}`));

/** A runner with one OpenCode runtime and the controls under test. */
const remoteLive = async ({
  send = () => Effect.succeed(accepted),
  resume = unexpected("resume"),
  sideChatFork = unexpected("sideChatFork"),
  forkSession = unexpected("forkSession"),
  updateSessionModel = unexpected("updateSessionModel"),
  disabledModels,
  capabilities,
}: {
  send?: Send;
  resume?: AgentSessionRuntimeAdapterPort["resumeSession"];
  sideChatFork?: AgentSessionRuntimeAdapterPort["sideChatFork"];
  forkSession?: AgentSessionRuntimeAdapterPort["forkSession"];
  updateSessionModel?: AgentSessionRuntimeAdapterPort["updateSessionModel"];
  disabledModels?: import("@openducktor/contracts").DisabledProviderModels[];
  capabilities?: ReadonlySet<string>;
}) => {
  const adapter: AgentSessionRuntimeAdapterPort = {
    queries: unexpectedRuntimeQueries,
    sessionImport: unexpectedSessionImport,
    textGeneration: unexpectedTextGeneration,
    agentAssets: unexpectedAgentAssets(),
    supportsSessionControl: true,
    beginGeneratedImageBatch: unexpected("beginGeneratedImageBatch"),
    releaseGeneratedImageBatch: unexpected("releaseGeneratedImageBatch"),
    describeGeneratedImages: unexpected("describeGeneratedImages"),
    resolveGeneratedImageSource: unexpected("resolveGeneratedImageSource"),
    binding: new AgentSessionLiveRegistration(
      { runtimeId: "runtime-1", runtimeKind: "opencode", runtimeProfileId: "opencode" },
      (mutation) => Effect.map(mutation, ({ value }) => value),
    ),
    listSnapshots: () => Effect.succeed([snapshot]),
    readSnapshot: () => Effect.succeed({ type: "live", session: snapshot }),
    loadContext: () => Effect.succeed(null),
    resolvePendingApproval: unexpected("resolvePendingApproval"),
    replyApproval: unexpected("replyApproval"),
    replyQuestion: unexpected("replyQuestion"),
    releaseRuntime: () => Effect.succeed([]),
    startSession: unexpected("startSession"),
    resumeSession: resume,
    continueInterruptedTurn: unexpected("continueInterruptedTurn"),
    sideChatFork,
    forkSession,
    sendUserMessage: send,
    updateSessionModel,
    controlGoal: unexpected("controlGoal"),
    updateSessionTitle: unexpected("updateSessionTitle"),
    stopBackgroundTask: unexpected("stopBackgroundTask"),
    stopSession: unexpected("stopSession"),
    releaseSession: unexpected("releaseSession"),
  };
  const published: AgentSessionLiveEnvelope[] = [];
  const runtimeAdmission = createTestRuntimeAdmissionGate();
  runtimeAdmission.open("opencode");
  const live = createAgentSessionLiveStateService({
    readModelPreferences: (_, id) => Effect.succeed({ name: id, disabledModels }),
    processStartAdmission: createInMemoryProcessStartAdmission(),
    batchPublications: unbatchedPublications,
    adapterRegistry: createLiveSessionAdapterRegistry(),
    runtimeAdmission,
    faultLog: () => Effect.void,
    publish: (envelope) => published.push(envelope),
  });
  await Effect.runPromise(live.registerRuntimeAdapter(adapter));
  const link = await openRunnerCoreLink(
    {},
    () => testRunnerLiveDeps({ live, resolveSessionProfileId: () => Effect.succeed("opencode") }),
    { "settings.agentRuntimesRead": () => Effect.succeed({}) },
  );
  links.push(link);
  const relay = createWorkStartGuardRelay(link.runner);
  return {
    published,
    close: link.close,
    relay,
    remote: createRemoteAgentSessionLive(
      link.runner,
      relay,
      Effect.succeed(capabilities ?? link.capabilities),
    ),
    policies: createRemoteRolePolicies(link.runner),
  };
};

const startupRecorder = (expected: string[]): StartupProgressRecorder => {
  const unused = () => {
    throw new Error("The test records only the preparation runtime.");
  };
  return {
    snapshot: unused,
    step: unused,
    plan: unused,
    ownership: unused,
    instruction: unused,
    phase: unused,
    settle: unused,
    finalize: unused,
    confirmStopped: unused,
    expectPreparationRuntime: (runtimeId) => expected.push(runtimeId),
  };
};

describe("remote live sessions", () => {
  test("a workflow fork sends only known role tools to a runner without subagents", async () => {
    const { remote, policies } = await remoteLive({
      capabilities: new Set(),
      forkSession: () =>
        Effect.succeed({
          ...ref,
          externalSessionId: "fork",
          startedAt: snapshot.startedAt,
          status: "idle",
        }),
    });
    const sessionScope = {
      kind: "workflow" as const,
      workspaceId: "repo",
      taskId: "t",
      role: "build",
    };
    const { externalSessionId, ...source } = ref;
    await Effect.runPromise(
      remote.forkSession({
        ...source,
        sessionScope,
        systemPrompt: "Build.",
        parentExternalSessionId: externalSessionId,
        rolePolicy: {
          tools: ["odt_start_subagent", "odt_read_task", "odt_get_subagent"],
          readOnly: true,
        },
      }),
    );
    expect(
      await Effect.runPromise(policies.read({ ...sessionScope, externalSessionId: "fork" })),
    ).toEqual({ tools: ["odt_read_task"], readOnly: true });
  });

  test("the server can restore a disabled binding after a failed save but cannot reselect it", async () => {
    const models: string[] = [];
    const { remote } = await remoteLive({
      disabledModels: [{ providerId: "provider", modelIds: ["disabled"] }],
      updateSessionModel: ({ model }) =>
        Effect.sync(() => {
          models.push(model!.modelId);
        }),
    });
    const input = {
      ...ref,
      sessionScope: sendInput.sessionScope,
      model: { providerId: "provider", modelId: "disabled" },
    };
    await expect(Effect.runPromise(remote.updateSessionModel(input))).rejects.toThrow("disabled");
    await Effect.runPromise(remote.updateSessionModel(input, "restore"));
    await expect(Effect.runPromise(remote.updateSessionModel(input))).rejects.toThrow("disabled");
    expect(models).toEqual(["disabled"]);
  });
  test("reads a runner session and reports the runtime that the startup waits for", async () => {
    const { remote } = await remoteLive({});
    const expected: string[] = [];

    const read = await Effect.runPromise(
      remote.read(ref).pipe(withStartupProgress(startupRecorder(expected))),
    );

    expect(read).toMatchObject({ type: "live", session: { ref, activity: "idle" } });
    expect(expected).toEqual(["runtime-1"]);
    expect(await Effect.runPromise(remote.list(ref))).toHaveLength(1);
  });

  test("keeps the active side chat fork target through selection and launch on the runner", async () => {
    const { workspaceId, runtimeKind, runnerId, workingDirectory } = ref;
    const sessionScope = sendInput.sessionScope;
    let forkedAt: string | undefined;
    const { remote } = await remoteLive({
      sideChatFork: (source) =>
        sideChatForkFromHistory(source, () =>
          Effect.succeed([
            {
              role: "user",
              messageId: "prompt",
              text: "Check it.",
              displayParts: [],
              timestamp: snapshot.startedAt,
              parts: [],
              state: "read",
            },
          ]),
        ),
      forkSession: (input) => {
        forkedAt = input.activeForkMessageId;
        return Effect.succeed({
          runnerId,
          runtimeKind,
          workingDirectory,
          startedAt: snapshot.startedAt,
          status: "idle",
          externalSessionId: "child",
        });
      },
    });
    const source = {
      ...ref,
      sessionScope,
      runtimeProfileId: runtimeKind,
      active: true,
      acceptedMessageId: "prompt",
    };
    expect(
      await Effect.runPromise(remote.sideChatFork({ ...source, acceptedMessageId: "missing" })),
    ).toBeNull();
    const selection = await Effect.runPromise(remote.sideChatFork(source));
    expect(selection).toEqual({ activeForkMessageId: "prompt" });
    await Effect.runPromise(
      remote.forkSession({
        runnerId,
        workspaceId,
        runtimeKind,
        workingDirectory,
        sessionScope,
        systemPrompt: "Build.",
        parentExternalSessionId: ref.externalSessionId,
        ...selection,
      }),
    );
    expect(forkedAt).toBe("prompt");
  });

  test("publishes server records and operations through the runner live state", async () => {
    const { published, remote } = await remoteLive({});
    const observation = {
      ref,
      kind: "submission" as const,
      pending: true,
      nativeOutcome: "not_issued" as const,
    };

    await Effect.runPromise(
      remote.publishTaskSessionRecords(ref, {
        workspaceId: "repo",
        taskId: "task-1",
        agentSessions: [],
      }),
    );
    await Effect.runPromise(
      remote.publishOperation({ type: "session_operation_updated", observation }),
    );

    expect(published.slice(-2)).toMatchObject([
      { type: "task_session_records_updated", taskId: "task-1", liveSession: { ref } },
      { type: "session_operation_updated", observation },
    ]);
  });

  test("returns a typed failure if the runner disconnects before retention", async () => {
    const { remote, close } = await remoteLive({});
    close();
    const failure = await Effect.runPromise(
      Effect.flip(
        remote.retainOperation({
          ref,
          kind: "submission",
          pending: false,
          nativeOutcome: "uncertain",
        }),
      ),
    );
    expect(failure).toBeInstanceOf(HostOperationError);
    expect(failure.message).toMatch(/closed/i);
  });

  test("reports native progress of a send before its result", async () => {
    const { remote } = await remoteLive({
      send: (input, options) =>
        Effect.sync(() => {
          input.onWorkIssued?.();
          options?.onSent?.();
          input.onWorkAccepted?.();
          return accepted;
        }),
    });
    const order: string[] = [];

    await Effect.runPromise(
      remote
        .sendUserMessage(
          {
            ...sendInput,
            onWorkIssued: () => order.push("issued"),
            onWorkAccepted: () => order.push("accepted"),
          },
          { onSent: () => order.push("sent") },
        )
        .pipe(Effect.tap(() => Effect.sync(() => order.push("result")))),
    );

    expect(order).toEqual(["issued", "sent", "accepted", "result"]);
  });

  test("fails a send that the server revoked while it ran on the runner", async () => {
    let entered = () => {};
    const sendStarted = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { relay, remote } = await remoteLive({
      send: (_input, options) =>
        Effect.promise(() => {
          entered();
          return released;
        }).pipe(
          Effect.andThen(
            Effect.try({
              try: () => options?.assertCurrent?.(),
              catch: (cause) =>
                cause instanceof HostValidationError
                  ? cause
                  : new HostOperationError({ operation: "send", message: String(cause) }),
            }),
          ),
          Effect.as(accepted),
        ),
    });
    let current = true;
    const assertCurrent = () => {
      if (!current)
        throw new HostValidationError({ field: "operation", message: "Stop canceled this send." });
    };

    const sent = Effect.runPromise(
      Effect.flip(remote.sendUserMessage(sendInput, { assertCurrent })),
    );
    await sendStarted;
    current = false;
    await Effect.runPromise(relay.revokeStale());
    release();

    const failure = await sent;
    expect(failure).toBeInstanceOf(HostValidationError);
    expect(failure.message).toBe("Stop canceled this send.");
  });

  test("revokes on the runner the work start of a send whose server call ended", async () => {
    let entered = () => {};
    const sendStarted = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let checked = (_outcome: string) => {};
    const runnerCheck = new Promise<string>((resolve) => {
      checked = resolve;
    });
    const { remote } = await remoteLive({
      send: (_input, options) =>
        Effect.promise(() => {
          entered();
          return released;
        }).pipe(
          Effect.andThen(
            Effect.sync(() => {
              try {
                options?.assertCurrent?.();
                checked("current");
              } catch (cause) {
                checked(cause instanceof Error ? cause.message : String(cause));
              }
            }),
          ),
          Effect.as(accepted),
        ),
    });

    const sent = Effect.runFork(remote.sendUserMessage(sendInput, { assertCurrent: () => {} }));
    await sendStarted;
    await Effect.runPromise(Fiber.interrupt(sent));
    release();

    expect(await runnerCheck).toBe(
      "OpenDucktor stopped this action before it started its work. Start the action again.",
    );
  });

  test("checks a work start before the runner gets the control", async () => {
    let sends = 0;
    const { remote } = await remoteLive({
      send: () =>
        Effect.sync(() => {
          sends += 1;
          return accepted;
        }),
    });

    const failure = await Effect.runPromise(
      Effect.flip(
        remote.sendUserMessage({
          ...sendInput,
          workStartGuard: {
            assertCurrent: () => {
              throw new HostValidationError({ field: "operation", message: "Launch canceled." });
            },
          },
        }),
      ),
    );

    expect(failure).toMatchObject({ _tag: "HostValidationError", message: "Launch canceled." });
    expect(sends).toBe(0);
  });
});
