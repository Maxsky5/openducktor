import { inMemoryQueuePersistence } from "./test-support/in-memory-queue-persistence";
import { expect, test } from "bun:test";
import { Deferred, Effect } from "effect";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { AgentSessionBusyError } from "../../ports/agent-session-send-error";
import { createSessionOperationOwner } from "./session-operation-owner";
import { createAgentMessageDeliveryService } from "./agent-message-delivery-service";

const target = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace-1",
  runtimeKind: "codex" as const,
  workingDirectory: "/repo",
  externalSessionId: "session",
  sessionScope: { kind: "repository" as const, workspaceId: "workspace-1" },
};

test("Stop during queue Resume preparation retains the pause and prevents post-Stop delivery", async () => {
  const unexpected = () => Effect.die(new Error("Unexpected policy preparation"));
  const owner = createSessionOperationOwner({
    resolveRoot: () => Effect.succeed(target),
    retain: () => Effect.void,
    policyFor: () => ({
      run: (_ref, _operation, work) => work,
      runSend: (_ref, work) => work,
      validateRef: unexpected,
      prepareForkSource: () => Effect.die(new Error("unexpected fork source read")),
      prepareDelivery: unexpected,
      prepareSend: unexpected,
      prepareResume: unexpected,
      prepareModelUpdate: unexpected,
      recordAcceptedMessage: unexpected,
      recordAcceptedGoal: unexpected,
    }),
    publish: () => Effect.void,
  });
  const entered = Deferred.makeUnsafe<void>();
  const finish = Deferred.makeUnsafe<void>();
  const background: Effect.Effect<void, import("../../effect/host-errors").HostError>[] = [];
  let first = true;
  let stopped = false;
  let sentAfterStop = 0;
  const delivery = createAgentMessageDeliveryService({
    persistence: inMemoryQueuePersistence(),
    submissionFingerprint: JSON.stringify,
    runOperation: (ref, work, id) => owner.run(ref, "submission", work, id),
    commitQueueResume: (commit) => owner.commit(commit),
    prepare: Effect.succeed,
    prepareQueueResume: () =>
      Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(finish))),
    send: (input) =>
      owner.run(
        input,
        "submission",
        Effect.gen(function* () {
          const guard = yield* owner.options();
          guard.assertCurrent?.();
          if (first) {
            first = false;
            return yield* new AgentSessionBusyError({ message: "busy", cause: new Error("busy") });
          }
          guard.onSent();
          if (stopped) sentAfterStop += 1;
          const accepted = {
            type: "user_message" as const,
            externalSessionId: "session",
            timestamp: "2026-10-13T12:00:00Z",
            messageId: "message",
            message: "hello",
            parts: [],
            state: "read" as const,
          };
          yield* owner.accepted(accepted);
          return accepted;
        }),
        input.submissionId,
      ),
    steeringAvailability: () => Effect.succeed({ available: true }),
    publish: () => {},
    runInBackground: (work) => background.push(work),
    now: () => "2026-10-13T12:00:00Z",
  });
  try {
    await Effect.runPromise(
      delivery.submit({
        ...target,
        submissionId: "one",
        mode: "default",
        parts: [{ kind: "text", text: "hello" }],
      }),
    );
    await Effect.runPromise(delivery.pauseForStop(target));
    const resuming = Effect.runPromise(
      Effect.result(delivery.manage({ ...target, action: { kind: "resume" } })),
    );
    await Effect.runPromise(Deferred.await(entered));
    owner.cancel(target);
    await Effect.runPromise(delivery.pauseForStop(target));
    const stopping = Effect.runPromise(
      owner.run(
        target,
        "stop",
        Effect.sync(() => {
          stopped = true;
        }),
      ),
    );
    await Effect.runPromise(Deferred.succeed(finish, undefined));
    expect((await resuming)._tag).toBe("Failure");
    await stopping;
    for (const work of background) await Effect.runPromise(work);
    expect(sentAfterStop).toBe(0);
    expect(
      delivery.listQueues({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace-1" }),
    ).toMatchObject([
      {
        pause: { message: "You stopped the agent." },
        entries: [
          { submissionId: "one", state: "queued", parts: [{ kind: "text", text: "hello" }] },
        ],
      },
    ]);
  } finally {
    await Effect.runPromise(owner.shutdown());
  }
});
