import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";
import { describe, expect, test } from "bun:test";
import { AgentSessionTurnActiveError, interruptedTurnResumeError } from "@openducktor/core";
import { Effect } from "effect";
import { AgentSessionResumeError } from "../../ports/agent-session-resume-error";
import { AgentSessionBusyError } from "../../ports/agent-session-send-error";
import type { AgentSessionLiveAdapterChange } from "../../ports/agent-session-live-adapter-port";
import { AgentSessionLiveRegistration } from "../../ports/agent-session-live-adapter-port";
import { HostOperationError } from "../../effect/host-errors";
import { unbatchedPublications } from "../../test-support/live-publication-test-double";
import { createAgentSessionLiveStateService } from "../../application/agent-sessions/agent-session-live-state-service";
import { createLiveSessionAdapterRegistry } from "./live-session-adapter-registry";
import type { RuntimeLiveSessionLifecyclePort } from "../../ports/runtime-live-session-lifecycle-port";
import { createTestOpenCodeLiveSessionAdapterPreparer as createOpenCodeLiveSessionAdapterPreparer } from "./opencode-live-session-adapter.test-support";
import {
  controlMetadata,
  controlSummary,
  createLifecycle,
  createRuntimeHarness,
  prepareAdapter,
  ref,
  runtime,
  ignoreObservationLoss,
} from "./opencode-live-session-adapter.test-support";
import { createInMemoryProcessStartAdmission } from "../../test-support/in-memory-process-start-admission";

const opencodeRepoScope = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "opencode",
} as const;

const sessionScope = controlSummary.sessionAssociation;

describe("OpenCode live session controls", () => {
  test("removes the failed fork from host root restoration after a failed publication", async () => {
    const restored: string[][] = [];
    const harness = createRuntimeHarness({
      readSessionSources: async (_repoPath, roots) => {
        restored.push(roots?.map((root) => root.externalSessionId) ?? []);
        return { sources: [], failures: [] };
      },
    });
    const live = createAgentSessionLiveStateService({
      readModelPreferences: (_, id) => Effect.succeed({ name: id }),
      processStartAdmission: createInMemoryProcessStartAdmission(),
      batchPublications: unbatchedPublications,
      runtimeAdmission: { admit: (_kind, work) => work },
      adapterRegistry: createLiveSessionAdapterRegistry(),
      readSessionRootRefs: () => Effect.succeed([]),
      publish: (event) => {
        if (
          event.type === "session_upsert" &&
          event.session.ref.externalSessionId === "controlled-session"
        )
          throw new Error("Notification publication failed");
      },
      faultLog: () => Effect.void,
    });
    const prepared = await Effect.runPromise(
      createOpenCodeLiveSessionAdapterPreparer({
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        liveSessionLifecycle: live,
        prepareRuntime: harness.prepareRuntime,
      })(runtime, ignoreObservationLoss),
    );
    await Effect.runPromise(live.registerRuntimeAdapter(prepared.adapter));
    await Effect.runPromise(prepared.startForwarding());
    try {
      const failure = await Effect.runPromise(
        prepared.adapter.forkSession({
          ...ref,
          sessionScope,
          systemPrompt: "Build it",
          parentExternalSessionId: "source-session",
          forkPoint: { messageId: "native-reply" },
        }),
      ).catch((cause: unknown) => cause);
      expect(String(failure)).toContain("Notification publication failed");
      await Effect.runPromise(live.refresh({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }));
      expect(restored.at(-1)).toEqual([]);
      expect(
        await Effect.runPromise(live.list({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" })),
      ).toEqual([]);
    } finally {
      await Effect.runPromise(live.releaseRuntime(runtime.runtimeId));
    }
  });

  test.each([
    { publication: "failure", stopFails: false },
    { publication: "failure", stopFails: true },
    { publication: "defect", stopFails: false },
  ])(
    "releases an unsaved native fork after publication $publication, even when Stop fails=$stopFails",
    async ({ publication, stopFails }) => {
      const harness = createRuntimeHarness();
      const changes: AgentSessionLiveAdapterChange[] = [];
      const lifecycle: RuntimeLiveSessionLifecyclePort = {
        ...createLifecycle(changes),
        createRuntimeRegistration: (binding) =>
          new AgentSessionLiveRegistration(binding, (mutation) =>
            mutation.pipe(
              Effect.flatMap((result) => {
                changes.push(...result.changes);
                if (!result.admittedRoot) return Effect.succeed(result.value);
                return publication === "defect"
                  ? Effect.die(new Error("Publication failed"))
                  : Effect.fail(
                      new HostOperationError({
                        operation: "test.publish",
                        message: "Publication failed",
                      }),
                    );
              }),
            ),
          ),
      };
      const prepared = await Effect.runPromise(
        createOpenCodeLiveSessionAdapterPreparer({
          resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
          liveSessionLifecycle: lifecycle,
          prepareRuntime: async (input) => {
            const native = await harness.prepareRuntime(input);
            const stop = native.connection.stopSession;
            native.connection.stopSession = async (ref) => {
              await stop(ref);
              if (stopFails) throw new Error("Stop failed");
            };
            return native;
          },
        })(runtime, ignoreObservationLoss),
      );
      await Effect.runPromise(prepared.startForwarding());
      try {
        const result = await Effect.runPromise(
          prepared.adapter.forkSession({
            ...ref,
            sessionScope,
            systemPrompt: "Build it",
            parentExternalSessionId: "source-session",
            forkPoint: { messageId: "native-reply" },
          }),
        ).catch((cause: unknown) => cause);
        expect(String(result)).toContain("Publication failed");
        expect(String(result)).toContain("controlled-session");
        if (stopFails) expect(String(result)).toContain("Stop failed");
        expect(harness.controlCalls.map(({ operation }) => operation)).toEqual([
          "fork",
          "stop",
          "release",
        ]);
        expect(harness.controlCalls.slice(1)).toEqual([
          { operation: "stop", input: { ...ref, externalSessionId: "controlled-session" } },
          { operation: "release", input: { ...ref, externalSessionId: "controlled-session" } },
        ]);
        expect(await Effect.runPromise(prepared.adapter.listSnapshots())).toEqual([]);
      } finally {
        await Effect.runPromise(prepared.adapter.releaseRuntime());
      }
    },
  );

  test("publishes created forks without task ownership or a subagent parent", async () => {
    const { adapter, harness, changes: publishedChanges } = await prepareAdapter();
    try {
      await Effect.runPromise(
        adapter.forkSession({
          ...opencodeRepoScope,
          workingDirectory: "/repo/worktree",
          sessionScope,
          systemPrompt: "Build it",
          parentExternalSessionId: "planner-session",
          sourceWorkingDirectory: "/repo/source",
          forkPoint: { messageId: "native-reply" },
        }),
      );

      expect(harness.controlCalls).toContainEqual({
        operation: "fork",
        input: expect.objectContaining({
          parentExternalSessionId: "planner-session",
          sourceWorkingDirectory: "/repo/source",
          forkPoint: { messageId: "native-reply" },
        }),
      });
      const snapshots = await Effect.runPromise(adapter.listSnapshots());
      const fork = snapshots.find(
        (snapshot) => snapshot.ref.externalSessionId === "controlled-session",
      );
      if (!fork) {
        throw new Error("Expected a live workflow fork.");
      }
      expect(fork.repositoryScope).toBeUndefined();
      expect(fork.parentExternalSessionId).toBeUndefined();
      expect(publishedChanges).toContainEqual({ type: "session_upsert", snapshot: fork });
    } finally {
      await Effect.runPromise(adapter.releaseRuntime());
    }
  });

  test("registers a resumed session only from its OpenDucktor control result", async () => {
    const { adapter } = await prepareAdapter();
    try {
      await Effect.runPromise(
        adapter.resumeSession({
          resumeMode: "reattach",
          ...ref,
          externalSessionId: "controlled-session",
          sessionScope,
        }),
      );
      const snapshots = await Effect.runPromise(adapter.listSnapshots());
      expect(snapshots).toEqual([
        expect.objectContaining({
          ref: expect.objectContaining({ externalSessionId: "controlled-session" }),
        }),
      ]);
      expect(snapshots[0]?.parentExternalSessionId).toBeUndefined();
    } finally {
      await Effect.runPromise(adapter.releaseRuntime());
    }
  });

  test("forwards the prepared model and system prompt to a continuation", async () => {
    const { adapter, harness } = await prepareAdapter();
    const model = {
      runtimeKind: "opencode" as const,
      providerId: "openai",
      modelId: "gpt-5",
      variant: "medium",
    };

    try {
      await Effect.runPromise(
        adapter.continueInterruptedTurn({
          ...ref,
          externalSessionId: "controlled-session",
          sessionScope,
          model,
          systemPrompt: "Keep the stored plan.",
        }),
      );

      expect(harness.controlCalls).toContainEqual({
        operation: "continue",
        input: expect.objectContaining({
          externalSessionId: "controlled-session",
          model,
          systemPrompt: "Keep the stored plan.",
        }),
      });
    } finally {
      await Effect.runPromise(adapter.releaseRuntime());
    }
  });

  test("sends to a stored workflow session without live state", async () => {
    const { adapter, harness, changes: publishedChanges } = await prepareAdapter();

    try {
      await expect(
        Effect.runPromise(
          adapter.sendUserMessage({
            delivery: "new_turn",
            ...ref,
            sessionScope,
            parts: [{ kind: "text", text: "Hello" }],
          }),
        ),
      ).resolves.toMatchObject({ type: "user_message", externalSessionId: "session-1" });
      expect(harness.controlCalls).toContainEqual({
        operation: "send",
        input: expect.objectContaining({ externalSessionId: "session-1", sessionScope }),
      });
      expect(publishedChanges).toContainEqual({
        type: "transcript_event",
        event: expect.objectContaining({
          type: "user_message",
          externalSessionId: "session-1",
        }),
      });
    } finally {
      await Effect.runPromise(adapter.releaseRuntime());
    }
  });

  test("reports a send to a busy session as a typed busy error", async () => {
    const harness = createRuntimeHarness();
    const prepared = await Effect.runPromise(
      createOpenCodeLiveSessionAdapterPreparer({
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
        liveSessionLifecycle: createLifecycle([]),
        prepareRuntime: async (input) => {
          const native = await harness.prepareRuntime(input);
          return {
            ...native,
            connection: {
              ...native.connection,
              sendUserMessage: async () => {
                throw new AgentSessionTurnActiveError("session-1");
              },
            },
          };
        },
      })(runtime, ignoreObservationLoss),
    );

    try {
      const result = await Effect.runPromise(
        Effect.result(
          prepared.adapter.sendUserMessage({
            delivery: "new_turn",
            ...ref,
            sessionScope,
            parts: [{ kind: "text", text: "Hello" }],
          }),
        ),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag !== "Failure") throw new Error("Expected a busy failure");
      expect(result.failure).toBeInstanceOf(AgentSessionBusyError);
    } finally {
      await Effect.runPromise(prepared.adapter.releaseRuntime());
    }
  });

  test("maps a native continuation identity mismatch to the typed resume failure", async () => {
    const { adapter } = await prepareAdapter(
      createRuntimeHarness({
        continueInterruptedTurnError: interruptedTurnResumeError({
          reason: "identity_mismatch",
          message:
            "OpenCode session 'controlled-session' is registered to repo '/repo' and working directory '/repo/other-worktree'.",
        }),
      }),
    );

    try {
      const failure = await Effect.runPromise(
        Effect.flip(
          adapter.continueInterruptedTurn({
            ...ref,
            externalSessionId: "controlled-session",
            sessionScope,
          }),
        ),
      );

      expect(failure).toBeInstanceOf(AgentSessionResumeError);
      expect(failure).toMatchObject({
        reason: "identity_mismatch",
        operation: "opencode-live-session.continue-interrupted-turn",
        nextAction:
          "Reopen the session from the session list so the stored identity matches, then retry Resume.",
      });
    } finally {
      await Effect.runPromise(adapter.releaseRuntime());
    }
  });

  test("returns metadata-only controls while the host retains runtime state", async () => {
    const { adapter, harness, changes: publishedChanges } = await prepareAdapter();
    const controlRef = { ...ref, externalSessionId: "controlled-session" };
    const startInput = {
      ...opencodeRepoScope,
      workingDirectory: "/repo/worktree",
      sessionScope,
      systemPrompt: "Build it",
    };

    await expect(Effect.runPromise(adapter.startSession(startInput))).resolves.toEqual({
      ...controlMetadata,
      runnerId: TEST_RUNNER_ID,
    });
    await expect(Effect.runPromise(adapter.readSnapshot(controlRef))).resolves.toMatchObject({
      type: "live",
    });
    await Effect.runPromise(
      adapter.resumeSession({
        resumeMode: "reattach",
        ...controlRef,
        sessionScope: startInput.sessionScope,
      }),
    );
    await Effect.runPromise(
      adapter.forkSession({
        ...startInput,
        parentExternalSessionId: "parent-1",
      }),
    );
    let sent = 0;
    const accepted = await Effect.runPromise(
      adapter.sendUserMessage(
        {
          delivery: "new_turn",
          ...controlRef,
          sessionScope: startInput.sessionScope,
          parts: [{ kind: "text", text: "Hello" }],
        },
        {
          onSent: () => {
            sent += 1;
          },
        },
      ),
    );
    expect(accepted.type).toBe("user_message");
    // The OpenCode connection reports when it sends the native request.
    expect(sent).toBe(1);
    expect(publishedChanges.filter((change) => change.type === "transcript_event")).toEqual([
      {
        type: "transcript_event",
        event: {
          type: "user_message",
          externalSessionId: "controlled-session",
          timestamp: "2026-07-16T10:03:00.000Z",
          messageId: "user-1",
          message: "Hello",
          parts: [{ kind: "text", text: "Hello" }],
          state: "queued",
          sessionRef: controlRef,
        },
      },
    ]);

    await Effect.runPromise(
      adapter.updateSessionModel({
        ...controlRef,
        sessionScope: startInput.sessionScope,
        model: null,
      }),
    );
    await Effect.runPromise(adapter.stopSession(controlRef));
    await expect(Effect.runPromise(adapter.readSnapshot(controlRef))).resolves.toMatchObject({
      type: "live",
    });
    await Effect.runPromise(
      adapter.resumeSession({
        resumeMode: "reattach",
        ...controlRef,
        sessionScope: startInput.sessionScope,
      }),
    );
    await expect(Effect.runPromise(adapter.readSnapshot(controlRef))).resolves.toMatchObject({
      type: "live",
    });
    await Effect.runPromise(adapter.releaseSession(controlRef));
    await expect(Effect.runPromise(adapter.readSnapshot(controlRef))).resolves.toEqual({
      type: "missing",
      ref: controlRef,
    });

    expect(harness.controlCalls.map((call) => call.operation)).toEqual([
      "start",
      "resume",
      "fork",
      "send",
      "model",
      "stop",
      "resume",
      "release",
    ]);
    expect(harness.controlCalls[0]?.input).toMatchObject({
      runtimeKind: "opencode",
      runtimePolicy: { kind: "opencode" },
      sessionScope: startInput.sessionScope,
    });
    await expect(Effect.runPromise(adapter.releaseRuntime())).resolves.toEqual([]);
    expect(harness.releaseCalls).toEqual(["runtime-1"]);
  });

  test("keeps concurrent session events current while a slash command send is pending", async () => {
    const { promise: sendStarted, resolve: resolveSendStarted } = Promise.withResolvers<void>();
    const { promise: sendBarrier, resolve: releaseSend } = Promise.withResolvers<void>();
    const {
      adapter,
      harness,
      changes: publishedChanges,
    } = await prepareAdapter(
      createRuntimeHarness({
        sendUserMessageBarrier: sendBarrier,
        onSendUserMessage: resolveSendStarted,
      }),
    );
    await Effect.runPromise(
      adapter.resumeSession({ resumeMode: "reattach", ...ref, sessionScope }),
    );
    await Effect.runPromise(
      adapter.resumeSession({
        resumeMode: "reattach",
        ...ref,
        externalSessionId: "session-2",
        sessionScope,
      }),
    );
    publishedChanges.length = 0;
    const sending = Effect.runPromise(
      adapter.sendUserMessage({
        delivery: "new_turn",
        ...ref,
        sessionScope,
        parts: [
          {
            kind: "slash_command",
            command: { id: "review", trigger: "review", title: "review", hints: [] },
          },
        ],
      }),
    );
    await sendStarted;

    const forwarding = harness.emit({
      type: "session_event",
      externalSessionId: "session-2",
      event: {
        type: "session_status",
        externalSessionId: "session-2",
        timestamp: "2026-07-16T10:04:00.000Z",
        status: { type: "busy", message: null },
      },
    });

    try {
      try {
        const result = await Promise.race([
          forwarding.then(() => "forwarded" as const),
          new Promise<"blocked">((resolve) => setTimeout(() => resolve("blocked"), 500)),
        ]);
        expect(result).toBe("forwarded");
        await expect(
          Effect.runPromise(adapter.readSnapshot({ ...ref, externalSessionId: "session-2" })),
        ).resolves.toMatchObject({ type: "live", session: { activity: "running" } });

        await harness.emit({
          type: "session_event",
          externalSessionId: "session-1",
          event: {
            type: "user_message",
            externalSessionId: "session-1",
            timestamp: "2026-07-16T10:04:01.000Z",
            messageId: "user-live",
            message: "/review",
            parts: [{ kind: "text", text: "/review" }],
            state: "queued",
          },
        });
        expect(publishedChanges).toContainEqual({
          type: "transcript_event",
          event: expect.objectContaining({
            type: "user_message",
            externalSessionId: "session-1",
            messageId: "user-live",
          }),
        });
        await harness.emit({
          type: "session_event",
          externalSessionId: "session-1",
          event: {
            type: "session_idle",
            externalSessionId: "session-1",
            timestamp: "2026-07-16T10:05:00.000Z",
          },
        });
      } finally {
        releaseSend();
        await sending;
        await forwarding;
      }

      await expect(Effect.runPromise(adapter.readSnapshot(ref))).resolves.toMatchObject({
        type: "live",
        session: { activity: "idle" },
      });
    } finally {
      await Effect.runPromise(adapter.releaseRuntime());
    }
  });

  test("serializes sends within one session while other sessions stay concurrent", async () => {
    const sendBarrier = Promise.withResolvers<void>();
    const firstSendStarted = Promise.withResolvers<void>();
    const secondSendStarted = Promise.withResolvers<void>();
    let startedSendCount = 0;
    const { adapter, harness } = await prepareAdapter(
      createRuntimeHarness({
        sendUserMessageBarrier: sendBarrier.promise,
        onSendUserMessage: () => {
          startedSendCount += 1;
          if (startedSendCount === 1) firstSendStarted.resolve();
          if (startedSendCount === 2) secondSendStarted.resolve();
        },
      }),
    );
    await Effect.runPromise(
      adapter.resumeSession({ resumeMode: "reattach", ...ref, sessionScope }),
    );
    await Effect.runPromise(
      adapter.resumeSession({
        resumeMode: "reattach",
        ...ref,
        externalSessionId: "session-2",
        sessionScope,
      }),
    );
    const send = (externalSessionId: string) =>
      Effect.runPromise(
        adapter.sendUserMessage({
          delivery: "new_turn",
          ...ref,
          externalSessionId,
          sessionScope,
          parts: [{ kind: "text", text: "Hello" }],
        }),
      );
    const first = send("session-1");
    let queued: ReturnType<typeof send> | undefined;
    let other: ReturnType<typeof send> | undefined;
    const sendOrder = () =>
      harness.controlCalls
        .filter((call) => call.operation === "send")
        .map((call) => call.input.externalSessionId);

    try {
      await firstSendStarted.promise;
      queued = send("session-1");
      other = send("session-2");
      expect(
        await Promise.race([
          secondSendStarted.promise.then(() => "started" as const),
          new Promise<"blocked">((resolve) => setTimeout(() => resolve("blocked"), 500)),
        ]),
      ).toBe("started");
      expect(sendOrder()).toEqual(["session-1", "session-2"]);

      sendBarrier.resolve();
      await Promise.all([first, queued, other]);
      expect(sendOrder()).toEqual(["session-1", "session-2", "session-1"]);
    } finally {
      sendBarrier.resolve();
      await Promise.allSettled([first, ...(queued ? [queued] : []), ...(other ? [other] : [])]);
      await Effect.runPromise(adapter.releaseRuntime());
    }
  });

  test("holds a send out of a session while the interrupted-turn continuation runs", async () => {
    const { promise: continuationBarrier, resolve: releaseContinuation } =
      Promise.withResolvers<void>();
    const { promise: continuationStarted, resolve: resolveContinuationStarted } =
      Promise.withResolvers<void>();
    const { promise: sendStarted, resolve: resolveSendStarted } = Promise.withResolvers<void>();
    const { adapter, harness } = await prepareAdapter(
      createRuntimeHarness({
        continueInterruptedTurnBarrier: continuationBarrier,
        onContinueInterruptedTurn: resolveContinuationStarted,
        onSendUserMessage: resolveSendStarted,
      }),
    );
    await Effect.runPromise(
      adapter.resumeSession({ resumeMode: "reattach", ...ref, sessionScope }),
    );
    await Effect.runPromise(
      adapter.resumeSession({
        resumeMode: "reattach",
        ...ref,
        externalSessionId: "session-2",
        sessionScope,
      }),
    );
    const send = (externalSessionId: string) =>
      Effect.runPromise(
        adapter.sendUserMessage({
          delivery: "new_turn",
          ...ref,
          externalSessionId,
          sessionScope,
          parts: [{ kind: "text", text: "Hello" }],
        }),
      );

    const continuation = Effect.runPromise(
      adapter.continueInterruptedTurn({ ...ref, sessionScope }),
    );
    let queued: ReturnType<typeof send> | undefined;
    let other: ReturnType<typeof send> | undefined;
    const controlOrder = () =>
      harness.controlCalls
        .filter((call) => call.operation === "continue" || call.operation === "send")
        .map((call) => `${call.operation}:${call.input.externalSessionId}`);

    try {
      await continuationStarted;

      queued = send("session-1");
      other = send("session-2");
      expect(
        await Promise.race([
          sendStarted.then(() => "started" as const),
          new Promise<"blocked">((resolve) => setTimeout(() => resolve("blocked"), 500)),
        ]),
      ).toBe("started");
      expect(controlOrder()).toEqual(["continue:session-1", "send:session-2"]);

      releaseContinuation();
      await Promise.all([continuation, queued, other]);
      expect(controlOrder()).toEqual(["continue:session-1", "send:session-2", "send:session-1"]);
    } finally {
      releaseContinuation();
      await Promise.allSettled([
        continuation,
        ...(queued ? [queued] : []),
        ...(other ? [other] : []),
      ]);
      await Effect.runPromise(adapter.releaseRuntime());
    }
  });

  test("accepts a send result that arrives after live state is released", async () => {
    const { promise: sendStarted, resolve: resolveSendStarted } = Promise.withResolvers<void>();
    const { promise: sendBarrier, resolve: releaseSend } = Promise.withResolvers<void>();
    const { adapter, changes: publishedChanges } = await prepareAdapter(
      createRuntimeHarness({
        sendUserMessageBarrier: sendBarrier,
        onSendUserMessage: resolveSendStarted,
      }),
    );
    await Effect.runPromise(
      adapter.resumeSession({ resumeMode: "reattach", ...ref, sessionScope }),
    );
    const sending = Effect.runPromise(
      adapter.sendUserMessage({
        delivery: "new_turn",
        ...ref,
        sessionScope,
        parts: [{ kind: "text", text: "Hello" }],
      }),
    );
    await sendStarted;

    try {
      await Effect.runPromise(adapter.releaseSession(ref));
      releaseSend();

      await expect(sending).resolves.toMatchObject({
        type: "user_message",
        externalSessionId: "session-1",
      });
      await expect(Effect.runPromise(adapter.readSnapshot(ref))).resolves.toEqual({
        type: "missing",
        ref,
      });
      expect(
        publishedChanges.filter(
          (change) =>
            change.type === "transcript_event" && change.event.externalSessionId === "session-1",
        ),
      ).toEqual([
        {
          type: "transcript_event",
          event: expect.objectContaining({
            type: "user_message",
            externalSessionId: "session-1",
          }),
        },
      ]);
    } finally {
      releaseSend();
      await sending;
      await Effect.runPromise(adapter.releaseRuntime());
    }
  });

  test("projects status events without changing another registered session", async () => {
    const { adapter, harness, changes: publishedChanges } = await prepareAdapter();
    await Effect.runPromise(
      adapter.resumeSession({ resumeMode: "reattach", ...ref, sessionScope }),
    );
    await Effect.runPromise(
      adapter.resumeSession({
        resumeMode: "reattach",
        ...ref,
        externalSessionId: "session-2",
        sessionScope,
      }),
    );
    publishedChanges.length = 0;

    await harness.emit({
      type: "session_event",
      externalSessionId: "session-1",
      event: {
        type: "session_status",
        externalSessionId: "session-1",
        timestamp: "2026-07-16T10:02:00.000Z",
        status: { type: "busy", message: null },
      },
    });

    await expect(Effect.runPromise(adapter.readSnapshot(ref))).resolves.toMatchObject({
      type: "live",
      session: { activity: "running" },
    });
    await expect(
      Effect.runPromise(adapter.readSnapshot({ ...ref, externalSessionId: "session-2" })),
    ).resolves.toMatchObject({
      type: "live",
      session: { activity: "running" },
    });

    await harness.emit({
      type: "session_event",
      externalSessionId: "session-1",
      event: {
        type: "session_status",
        externalSessionId: "session-1",
        timestamp: "2026-07-16T10:03:00.000Z",
        status: { type: "idle" },
      },
    });

    await expect(Effect.runPromise(adapter.readSnapshot(ref))).resolves.toMatchObject({
      type: "live",
      session: { activity: "idle" },
    });
    expect(
      publishedChanges
        .filter((change) => change.type === "session_upsert")
        .map((change) => (change.type === "session_upsert" ? change.snapshot.activity : null)),
    ).toEqual(["idle"]);
  });

  test("keeps the current activity when a title update runs", async () => {
    const { adapter, harness, changes: publishedChanges } = await prepareAdapter();
    await Effect.runPromise(
      adapter.resumeSession({ resumeMode: "reattach", ...ref, sessionScope }),
    );
    await harness.emit({
      type: "session_event",
      externalSessionId: "session-1",
      event: {
        type: "session_idle",
        externalSessionId: "session-1",
        timestamp: "2026-07-16T10:02:00.000Z",
      },
    });
    publishedChanges.length = 0;

    try {
      await Effect.runPromise(adapter.updateSessionTitle({ ...ref, title: "Renamed" }));

      await expect(Effect.runPromise(adapter.readSnapshot(ref))).resolves.toMatchObject({
        type: "live",
        session: { activity: "idle", title: "Renamed" },
      });
      expect(
        publishedChanges
          .filter((change) => change.type === "session_upsert")
          .map((change) => (change.type === "session_upsert" ? change.snapshot.activity : null)),
      ).toEqual(["idle"]);
    } finally {
      await Effect.runPromise(adapter.releaseRuntime());
    }
  });
});
