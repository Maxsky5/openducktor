import { createTestLiveStateService } from "../../../test-support/live-state-service";
import { testRunnerLiveDeps } from "../../../test-support/runner-live-deps";
import { afterEach, describe, expect, test } from "bun:test";
import {
  type AgentMessageQueueSnapshot,
  type AgentSessionLiveEnvelope,
  type HostEventEnvelope,
  CLAUDE_RUNTIME_DESCRIPTOR,
} from "@openducktor/contracts";
import { Deferred, Effect, Fiber } from "effect";
import { createReviewTaskWorkflow } from "@openducktor/workflows/test-support";
import { createSubagentCoordinator } from "../../../application/subagents/subagent-coordinator";
import {
  setupSubagentTests,
  transcript,
} from "../../../application/subagents/test-support/coordinator";
import { createNodeSubagentPersistence } from "./node-subagents";
import { createRemoteAgentSessionLive } from "../../../adapters/runner-link/server-side/remote-agent-session-live";
import { createWorkStartGuardRelay } from "../../../adapters/runner-link/server-side/work-start-guard-relay";
import type { AgentSessionLiveStateService } from "../../../application/agent-sessions/agent-session-live-state-service";
import { HostValidationError } from "../../../effect/host-errors";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { lateBound } from "../shared/late-bound";
import type { RunnerLinkServerSide } from "../../../ports/runner-link-channel-port";
import {
  createRunnerStoreTestPorts,
  createWorkspaceCheckoutsTestDouble,
} from "../../../test-support/runner-store-test-doubles";
import { createRunnerHostEventForwarder } from "../../../interface/runner-link/server/runner-host-events";
import { createRunnerInputScope } from "../../../interface/runner-link/server/runner-input-scope";
import { createTestRunnerRegistry } from "../../../test-support/runner-registry";
import { runOnTestRunner } from "../../../test-support/test-runner";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import type { NodeRunnerLiveInputs } from "../../../adapters/runner-link/runner-side/server-live-inputs";
import {
  createLiveServerRequests,
  type LiveServerRequestsInput,
} from "../../../interface/runner-link/server/live-server-requests";
import { inMemoryQueuePersistence } from "../../../application/agent-sessions/test-support/in-memory-queue-persistence";
import { withServerMessageQueues } from "../../../application/agent-sessions/server-message-queue-live";
import {
  createHarness,
  foregroundEnd,
  sessionState,
} from "../../../application/agent-sessions/test-support/agent-message-delivery-harness";

const links: { close(): void }[] = [];

describe("subagent persistence during shutdown", () => {
  const fixture = setupSubagentTests();
  test("the last runner batch still links a follow-up after outbound delivery has stopped", async () => {
    const h = await fixture();
    const first = await h.start();
    if (first.returned !== "started") throw new Error("Missing admission");
    await h.flush();
    const child = h.child(first.subagentId);
    await h.end(child, "Done");
    await h.flush();
    const pending = Deferred.makeUnsafe<void>();
    const errors: Error[] = [];
    const report = (error: Error) =>
      Effect.sync(() => {
        errors.push(error);
      });
    const persistence = createNodeSubagentPersistence(report);
    const coordinator = createSubagentCoordinator({
      ...h.deps,
      persist: persistence.persist,
      awaitJournal: () => Deferred.await(pending),
    });
    await Effect.runPromise(coordinator.prepareSubagent(child));
    await Effect.runPromise(coordinator.shutdown());
    const forward = createRunnerHostEventForwarder({
      readDisabledModels: () => Effect.succeed([]),
      scope: runnerInput(child.runnerId),
      publish: () => {},
      observeLive: () => {},
      reportFailure: report,
      messageQueues: {
        listQueues: () => [],
        observeChanges: (changes) => Effect.sync(() => coordinator.observe(changes)),
      },
    });
    const accepted = await Effect.runPromise(h.accept({ ...h.sent[0]!, submissionId: "follow" }));
    forward.onHostEventBatch("start");
    forward.onHostEvent({
      channel: "openducktor://agent-session-live-event",
      payload: transcript({ ...accepted, sessionRef: child }),
    });
    forward.onHostEventBatch("end");
    await Effect.runPromise(forward.flush());
    const draining = Effect.runFork(persistence.drain());
    expect(draining.pollUnsafe()).toBeUndefined();
    Deferred.doneUnsafe(pending, Effect.void);
    await Effect.runPromise(Fiber.join(draining));
    forward.close();
    expect(errors).toEqual([]);
    const recovered = createSubagentCoordinator(h.deps);
    const current = await runOnTestRunner(
      recovered.tools.odt_get_subagent(h.caller, { subagentId: first.subagentId }),
    );
    expect(current.runId).not.toBe(first.runId);
    expect(current.promptMessageId).toBe(accepted.messageId);
  });
});

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

const scope = { runnerId: TEST_RUNNER_ID, workspaceId: "repo" };
const runnerInput = (runnerId = TEST_RUNNER_ID) => {
  const { registry } = createTestRunnerRegistry([{ ...scope, runnerId }]);
  return createRunnerInputScope(Effect.runSync(registry.resolve({ runnerId })), registry);
};
const ref = { ...scope, runtimeKind: "opencode" as const, workingDirectory: "/repo" };
const queue: AgentMessageQueueSnapshot = {
  target: {
    ...ref,
    externalSessionId: "session-1",
    sessionScope: { kind: "repository", workspaceId: "repo" },
  },
  revision: 1,
  entries: [],
  pause: null,
};
const removed = (externalSessionId: string): AgentSessionLiveEnvelope => ({
  type: "session_removed",
  ref: { ...ref, externalSessionId },
});

const unserved = (name: string) => () => Effect.die(new Error(`This test does not serve ${name}.`));

const serverInput = (input: Partial<LiveServerRequestsInput>): LiveServerRequestsInput => ({
  toolSupport: { subagents: true, routines: true },
  readSessionRootRefs: unserved("session.rootsRead"),
  workspaceWorkflows: { sessionTaskWorkflow: unserved("session.policyRead") },
  profiles: { findSessionProfileId: unserved("session.profileRead") },
  admission: {
    acquireProcessStart: unserved("admission.processStartHold"),
    releaseProcessStart: () => {
      throw new Error("This test does not serve admission.processStartHold.");
    },
    checkProcessStart: unserved("admission.processStartCheck"),
  },
  promptSettings: unserved("session.policyRead prompt settings"),
  resumeSession: unserved("session.resume"),
  readAutoResumeEnabled: unserved("settings.autoResumeRead"),
  listOpenWorkspaceIds: unserved("workspace.openScopesRead"),
  ...input,
});

/**
 * Opens a link from a test runner core to the live server requests of `input`. The live state of
 * the runner reads the server data of the live inputs of the core.
 */
const openLiveLink = async (
  input: Partial<LiveServerRequestsInput>,
  options: {
    hostEvents?: Pick<RunnerLinkServerSide, "onHostEvent" | "onHostEventBatch">;
  } = {},
) => {
  const runner = lateBound<{
    inputs: NodeRunnerLiveInputs;
    live: AgentSessionLiveStateService;
  }>("The runner core built no live sessions.");
  const link = await openRunnerCoreLink(
    {
      store: createRunnerStoreTestPorts({
        checkouts: createWorkspaceCheckoutsTestDouble([
          { workspaceId: "repo", repoPath: "/repo", worktreeBasePath: null },
        ]),
      }),
    },
    (inputs) => {
      const live = createTestLiveStateService({
        readSessionRootRefs: inputs.readSessionRootRefs,
        primeRolePolicies: inputs.primeRolePolicies,
      });
      runner.bind({ inputs, live });
      return testRunnerLiveDeps({
        live,
        resolveSessionProfileId: () => Effect.succeed(null),
      });
    },
    createLiveServerRequests(serverInput(input)),
    options.hostEvents,
  );
  links.push(link);
  return { link, ...runner.get(), close: link.close };
};

describe("live server requests", () => {
  test.each([true, false])(
    "restores subagent tools only when the runner can enforce them (%s)",
    async (subagents) => {
      const { inputs } = await openLiveLink({
        toolSupport: { subagents, routines: true },
        workspaceWorkflows: {
          sessionTaskWorkflow: () => Effect.succeed(createReviewTaskWorkflow()),
        },
      });
      const sessionScope = {
        kind: "workflow" as const,
        workspaceId: scope.workspaceId,
        taskId: "t",
        role: "editor",
      };
      const session = { ...ref, externalSessionId: "restored", sessionScope };
      await Effect.runPromise(inputs.primeRolePolicies(scope, [session]));
      const policy = inputs.resolveWorkflowRolePolicy({
        ...sessionScope,
        externalSessionId: session.externalSessionId,
      });
      expect(policy.readOnly).toBe(true);
      expect(policy.tools).toContain("odt_list_sessions");
      expect(policy.tools.includes("odt_start_subagent")).toBe(subagents);
    },
  );

  test.each([true, false])(
    "returns delegated roots only when the runner can enforce them (%s)",
    async (subagents) => {
      const ordinary = queue.target;
      const subagent = {
        subagentId: "worker",
        binding: {
          native: [{ kind: "opencode" as const, policy: [] }],
          mcpTools: [],
          rolePolicy: { tools: [], readOnly: true },
        },
      };
      const child = {
        ...ordinary,
        externalSessionId: "child",
        sessionScope: { ...ordinary.sessionScope, subagent },
      };
      const { inputs } = await openLiveLink({
        toolSupport: { subagents, routines: true },
        readSessionRootRefs: () => Effect.succeed([ordinary, child]),
      });
      const roots = await Effect.runPromise(inputs.readSessionRootRefs(scope));
      expect(roots).toEqual(subagents ? [ordinary, child] : [ordinary]);
    },
  );

  test("count a process start of the runner on the server until the start ends", async () => {
    let active = 0;
    const { inputs } = await openLiveLink({
      admission: {
        acquireProcessStart: (workspaceId) =>
          workspaceId === "closed"
            ? Effect.fail(
                new HostValidationError({ field: "workspaceId", message: "The workspace closed." }),
              )
            : Effect.sync(() => {
                active += 1;
              }),
        releaseProcessStart: () => {
          active -= 1;
        },
        checkProcessStart: unserved("admission.processStartCheck"),
      },
    });

    const during = await Effect.runPromise(
      inputs.processStartAdmission.run(
        "repo",
        Effect.sync(() => active),
      ),
    );
    const refused = await Effect.runPromise(
      inputs.processStartAdmission.run("closed", Effect.void).pipe(Effect.flip),
    );

    expect(during).toBe(1);
    expect(active).toBe(0);
    expect(refused).toBeInstanceOf(HostValidationError);
    expect(refused.message).toBe("The workspace closed.");
  });

  /** Opens a link whose server counts the process starts of `repo` until it releases them. */
  const openCountingLink = async () => {
    const counted = { active: 0 };
    const released = Promise.withResolvers<void>();
    const opened = await openLiveLink({
      admission: {
        acquireProcessStart: () =>
          Effect.sync(() => {
            counted.active += 1;
          }),
        releaseProcessStart: () => {
          counted.active -= 1;
          released.resolve();
        },
        checkProcessStart: unserved("admission.processStartCheck"),
      },
    });
    return { ...opened, counted, released: released.promise };
  };

  test("uncount a process start of the runner when the start is interrupted", async () => {
    const { inputs, counted, released } = await openCountingLink();
    const started = Promise.withResolvers<void>();

    const start = Effect.runFork(
      inputs.processStartAdmission.run(
        "repo",
        Effect.sync(() => started.resolve()).pipe(Effect.andThen(Effect.never)),
      ),
    );
    await started.promise;
    expect(counted.active).toBe(1);
    await Effect.runPromise(Fiber.interrupt(start));
    await released;

    expect(counted.active).toBe(0);
  });

  test("uncount a process start of the runner when the link closes", async () => {
    const { inputs, counted, released, close } = await openCountingLink();
    const started = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();

    const start = Effect.runPromise(
      inputs.processStartAdmission.run(
        "repo",
        Effect.sync(() => started.resolve()).pipe(
          Effect.andThen(Effect.promise(() => closed.promise)),
          Effect.as("started"),
        ),
      ),
    );
    await started.promise;
    expect(counted.active).toBe(1);
    close();
    await released;
    closed.resolve();

    expect(counted.active).toBe(0);
    // The start ends as it would without the server.
    expect(await start).toBe("started");
  });

  test("accepts only events owned by the remote runner and labels its runtime changes", async () => {
    const runnerId = crypto.randomUUID();
    const published: HostEventEnvelope[] = [];
    const failures: string[] = [];
    const forward = createRunnerHostEventForwarder({
      readDisabledModels: () => Effect.succeed([]),
      scope: runnerInput(runnerId),
      publish: (event) => published.push(event),
      messageQueues: { listQueues: () => [], observeChanges: () => Effect.void },
      observeLive: () => {},
      reportFailure: (failure) =>
        Effect.sync(() => {
          failures.push(failure.message);
        }),
    });
    try {
      forward.onHostEvent({
        channel: "openducktor://agent-session-live-event",
        payload: removed("owned-by-embedded-runner"),
      });
      forward.onHostEvent({
        channel: "openducktor://agent-session-live-event",
        payload: {
          type: "message_queue_updated",
          queue: { ...queue, target: { ...queue.target, runnerId } },
        },
      });
      forward.onHostEvent({
        channel: "openducktor://model-favorites-changed",
        payload: { runnerId, favorites: [] },
      });
      forward.onHostEvent({
        channel: "openducktor://browser-event",
        payload: { type: "tabs_not_saved", message: "Remote browser" },
      });
      forward.onHostEvent({
        channel: "openducktor://runtime-changed",
        payload: { type: "runtime_impact_changed", runtimeKinds: ["opencode"] },
      });
      await Effect.runPromise(forward.flush());
      expect(failures).toEqual([
        expect.stringContaining("does not own this resource"),
        expect.stringContaining("Only the server can publish queue"),
        expect.stringContaining("cannot publish a server event"),
      ]);
      expect(published).toEqual([
        {
          channel: "openducktor://browser-event",
          payload: { type: "tabs_not_saved", runnerId, message: "Remote browser" },
        },
        {
          channel: "openducktor://runtime-changed",
          payload: { type: "runtime_impact_changed", runtimeKinds: ["opencode"], runnerId },
        },
      ]);
    } finally {
      forward.close();
    }
  });

  test("match a late receipt before clients and queues see it", async () => {
    const clients: AgentSessionLiveEnvelope[] = [];
    const queues: AgentSessionLiveEnvelope[] = [];
    const observer: AgentSessionLiveEnvelope[] = [];
    const forward = createRunnerHostEventForwarder({
      readDisabledModels: () => Effect.succeed([]),
      scope: runnerInput(),
      confirmQueued: (payload) => {
        if (payload.type !== "transcript_event" || payload.event.type !== "user_message")
          return Effect.die(new Error("Expected a user message."));
        return Effect.succeed({
          ...payload,
          event: { ...payload.event, submissionId: "question" },
        });
      },
      publish: (event) => {
        if (event.channel === "openducktor://agent-session-live-event") clients.push(event.payload);
      },
      messageQueues: {
        listQueues: () => [],
        observeChanges: (items) =>
          Effect.sync(() => {
            queues.push(...items);
          }),
      },
      observeLive: (payload) => observer.push(payload),
      reportFailure: (failure) => Effect.die(failure),
    });
    links.push(forward);
    forward.onHostEvent({
      channel: "openducktor://agent-session-live-event",
      payload: {
        type: "transcript_event",
        event: {
          type: "user_message",
          sessionRef: queue.target,
          externalSessionId: queue.target.externalSessionId,
          messageId: "native-id",
          message: "Why?",
          parts: [],
          state: "read",
          timestamp: "2026-03-04T00:00:00Z",
        },
      },
    });
    await Effect.runPromise(forward.flush());
    const confirmed = [{ event: { submissionId: "question" } }];
    expect(clients).toMatchObject(confirmed);
    expect(queues).toMatchObject(confirmed);
    expect(observer).toMatchObject(confirmed);
  });

  test("a partial catalog of a runner that cannot read the choices hides the models that are off", async () => {
    const published: HostEventEnvelope[] = [];
    const forward = createRunnerHostEventForwarder({
      readDisabledModels: () => Effect.succeed([{ providerId: "claude", modelIds: ["opus"] }]),
      scope: runnerInput(),
      publish: (event) => published.push(event),
      messageQueues: { listQueues: () => [], observeChanges: () => Effect.void },
      observeLive: () => {},
      reportFailure: (failure) => Effect.die(failure),
    });
    links.push(forward);
    const entry = (modelId: string) => ({
      id: modelId,
      providerId: "claude",
      providerName: "Claude",
      modelId,
      modelName: modelId,
      variants: [],
    });
    forward.onHostEvent({
      channel: "openducktor://agent-session-live-event",
      payload: {
        type: "runtime_catalog_partial",
        scope: {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "repo",
          runtimeKind: "claude",
          runtimeProfileId: "claude",
          workingDirectory: "/repo",
        },
        catalog: {
          runtime: CLAUDE_RUNTIME_DESCRIPTOR,
          models: {
            status: "available",
            catalog: { models: [entry("opus"), entry("haiku")], defaultModelsByProvider: {} },
          },
        },
      },
    });
    await Effect.runPromise(forward.flush());
    expect(published).toMatchObject([
      {
        payload: {
          catalog: {
            models: {
              catalog: { models: [{ modelId: "haiku" }], disabledEntries: [{ modelId: "opus" }] },
            },
          },
        },
      },
    ]);
  });

  test("hold the failed turn and later events until the queue saves its pause", async () => {
    const persistence = inMemoryQueuePersistence();
    const delivery = createHarness(undefined, persistence);
    delivery.outcomes.push("busy");
    await delivery.submit("queued");
    const pauseStarted = Promise.withResolvers<void>();
    const pauseWrite = Promise.withResolvers<void>();
    persistence.store.write = ({ after }) =>
      after.pause
        ? Effect.promise(() => {
            pauseStarted.resolve();
            return pauseWrite.promise;
          })
        : Effect.void;
    const published: HostEventEnvelope[] = [];
    const forward = createRunnerHostEventForwarder({
      readDisabledModels: () => Effect.succeed([]),
      scope: runnerInput(),
      publish: (event) => published.push(event),
      messageQueues: delivery.service,
      observeLive: () => {},
      reportFailure: (failure) => Effect.die(failure),
    });
    links.push(forward);
    const live = (payload: AgentSessionLiveEnvelope): HostEventEnvelope => ({
      channel: "openducktor://agent-session-live-event",
      payload,
    });
    const first = live(removed("a"));
    const events: HostEventEnvelope[] = [
      first,
      live(foregroundEnd("failed")),
      {
        channel: "openducktor://runtime-changed",
        payload: {
          type: "runtime_impact_changed",
          runtimeKinds: ["opencode"],
          runnerId: TEST_RUNNER_ID,
        },
      },
      live(removed("b")),
    ];
    for (const event of events) forward.onHostEvent(event);
    await pauseStarted.promise;
    try {
      expect(published).toEqual([first]);
    } finally {
      pauseWrite.resolve();
    }
    await Effect.runPromise(forward.flush());
    expect(published).toEqual(events);
  });

  test("pause a queue before a release of the same runner batch, so no queued message starts", async () => {
    const delivery = createHarness();
    delivery.outcomes.push("busy");
    await delivery.submit("queued");
    delivery.upsertSession({ activity: "running", foregroundTurnActive: true });
    const published: string[] = [];
    const { promise: forwarded, resolve } = Promise.withResolvers<void>();
    const forward = createRunnerHostEventForwarder({
      readDisabledModels: () => Effect.succeed([]),
      scope: runnerInput(),
      publish: (envelope) => {
        published.push(
          envelope.channel === "openducktor://agent-session-live-event"
            ? envelope.payload.type
            : envelope.channel,
        );
        if (envelope.channel === "openducktor://runtime-changed") resolve();
      },
      messageQueues: {
        listQueues: delivery.service.listQueues,
        // A released queue starts its drain before the next host event.
        observeChanges: (envelopes) =>
          delivery.service
            .observeChanges(envelopes)
            .pipe(Effect.andThen(Effect.promise(delivery.runBackground))),
      },
      observeLive: () => {},
      reportFailure: (failure) => Effect.die(failure),
    });
    links.push(forward);
    const { inputs } = await openLiveLink(
      { readSessionRootRefs: () => Effect.succeed([]) },
      { hostEvents: forward },
    );

    // OpenCode reports an interrupted turn as an idle session and then the turn end.
    await Effect.runPromise(
      inputs.batchHostEvents(
        Effect.sync(() => {
          inputs.publishHostEvent({
            channel: "openducktor://agent-session-live-event",
            payload: { type: "session_upsert", session: sessionState({ activity: "idle" }) },
          });
          inputs.publishHostEvent({
            channel: "openducktor://agent-session-live-event",
            payload: foregroundEnd("interrupted"),
          });
        }),
      ),
    );
    inputs.publishHostEvent({
      channel: "openducktor://runtime-changed",
      payload: { type: "runtime_impact_changed", runtimeKinds: ["opencode"] },
    });
    await forwarded;
    await delivery.runBackground();

    expect(published).toEqual([
      "session_upsert",
      "transcript_event",
      "openducktor://runtime-changed",
    ]);
    expect(delivery.sentTexts()).toEqual(["queued:new_turn"]);
    expect(delivery.queueTexts()).toEqual(["queued:queued"]);
    expect(delivery.pause()).toContain("stopped before it finished");
  });

  test("forward and report the held host events after a close, and take no later event", async () => {
    const published: string[] = [];
    const failures: string[] = [];
    const { promise: reported, resolve } = Promise.withResolvers<void>();
    const forward = createRunnerHostEventForwarder({
      readDisabledModels: () => Effect.succeed([]),
      scope: runnerInput(),
      publish: (envelope) =>
        published.push(
          envelope.channel === "openducktor://agent-session-live-event"
            ? envelope.payload.type
            : envelope.channel,
        ),
      messageQueues: {
        listQueues: () => [],
        observeChanges: () => Effect.die(new Error("The queue pause failed.")),
      },
      observeLive: () => {},
      reportFailure: (failure) =>
        Effect.sync(() => {
          failures.push(failure.message);
          resolve();
        }),
    });

    forward.onHostEvent({
      channel: "openducktor://runtime-changed",
      payload: { type: "runtime_impact_changed", runtimeKinds: ["opencode"] },
    });
    forward.onHostEvent({
      channel: "openducktor://agent-session-live-event",
      payload: foregroundEnd("failed"),
    });
    forward.close();
    forward.onHostEvent({
      channel: "openducktor://agent-session-live-event",
      payload: removed("late"),
    });
    await reported;
    await Effect.runPromise(forward.flush());

    expect(published).toEqual(["openducktor://runtime-changed"]);
    expect(failures).toEqual([expect.stringContaining("The queue pause failed.")]);
  });

  test("fill the server message queues in forwarded snapshots and attach results", async () => {
    const published: HostEventEnvelope[] = [];
    const observed: string[] = [];
    const { promise: forwarded, resolve } = Promise.withResolvers<void>();
    const forward = createRunnerHostEventForwarder({
      readDisabledModels: () => Effect.succeed([]),
      scope: runnerInput(),
      publish: (envelope) => {
        published.push(envelope);
        resolve();
      },
      messageQueues: { listQueues: () => [queue], observeChanges: () => Effect.void },
      observeLive: (envelope) => observed.push(envelope.type),
      reportFailure: (failure) => Effect.die(failure),
    });
    links.push(forward);
    const { link, inputs } = await openLiveLink(
      { readSessionRootRefs: () => Effect.succeed([]) },
      { hostEvents: forward },
    );

    inputs.publishHostEvent({
      channel: "openducktor://agent-session-live-event",
      payload: { type: "snapshot", ...scope, sessions: [], messageQueues: [] },
    });
    await forwarded;
    const attached = await Effect.runPromise(
      withServerMessageQueues(
        createRemoteAgentSessionLive(
          link.runner,
          createWorkStartGuardRelay(link.runner),
          Effect.succeed(link.capabilities),
        ),
        () => ({ listQueues: () => [queue], observeAttached: () => {} }),
      ).attach(scope),
    );

    expect(published).toEqual([
      {
        channel: "openducktor://agent-session-live-event",
        payload: { type: "snapshot", ...scope, sessions: [], messageQueues: [queue] },
      },
    ]);
    expect(observed).toEqual(["snapshot"]);
    expect(attached.messageQueues).toEqual([queue]);
  });
});
