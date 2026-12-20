import { unbatchedPublications } from "../../test-support/live-publication-test-double";
import { describe, expect, test } from "bun:test";
import type {
  AgentSessionAuthorizedRoot,
  AgentSessionControlStartInput,
  AgentSessionLiveEnvelope,
  AgentSessionLiveRef,
  AgentSessionLiveSnapshot,
  RunnerWorkspaceRef,
  RuntimeKind,
} from "@openducktor/contracts";
import { Deferred, Effect } from "effect";
import { createLiveSessionAdapterRegistry } from "../../adapters/agent-sessions/live-session-adapter-registry";
import { createTestRuntimeAdmissionGate } from "../../test-support/runtime-admission-test-gate";
import { type HostError, HostOperationError } from "../../effect/host-errors";
import type { AgentSessionRuntimeAdapterPort } from "../../ports/agent-session-live-adapter-port";
import type { RuntimeAdmissionPort } from "../../ports/runtime-admission-port";
import { createAgentSessionRuntimeAdapterTestDouble } from "../../test-support/service-test-doubles";
import { createAgentSessionLiveStateService } from "./agent-session-live-state-service";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createInMemoryProcessStartAdmission } from "../../test-support/in-memory-process-start-admission";

const passThroughAdmission: RuntimeAdmissionPort = { admit: (_runtimeKind, effect) => effect };

/** A session of workspace `workspace-<name>`, in folder `/repo-<name>`. */
const ref = (
  name: string,
  externalSessionId: string,
  runtimeKind: RuntimeKind = "codex",
): AgentSessionLiveRef => ({
  runnerId: TEST_RUNNER_ID,
  workspaceId: `workspace-${name}`,
  runtimeKind,
  workingDirectory: `/repo-${name}/${externalSessionId}`,
  externalSessionId,
});

const snapshot = (sessionRef: AgentSessionLiveRef): AgentSessionLiveSnapshot => ({
  ref: sessionRef,
  activity: "idle",
  title: `Session ${sessionRef.externalSessionId}`,
  startedAt: "2026-07-16T10:00:00.000Z",
  pendingApprovals: [],
  pendingQuestions: [],
  contextUsage: null,
});

const sharedAdapter = (
  runtimeId: string,
  runtimeKind: RuntimeKind,
  overrides: Partial<Omit<AgentSessionRuntimeAdapterPort, "binding">>,
): AgentSessionRuntimeAdapterPort =>
  createAgentSessionRuntimeAdapterTestDouble(
    { runtimeId, runtimeKind, runtimeProfileId: runtimeKind },
    overrides,
  );

const createHarness = (
  input: {
    runtimeAdmission?: RuntimeAdmissionPort;
    readSessionRootRefs?: (
      scope: RunnerWorkspaceRef,
    ) => Effect.Effect<AgentSessionAuthorizedRoot[]>;
  } = {},
) => {
  const events: AgentSessionLiveEnvelope[] = [];
  const service = createAgentSessionLiveStateService({
    readModelPreferences: (_, id) => Effect.succeed({ name: id }),
    processStartAdmission: createInMemoryProcessStartAdmission(),
    batchPublications: unbatchedPublications,
    adapterRegistry: createLiveSessionAdapterRegistry(),
    runtimeAdmission: input.runtimeAdmission ?? passThroughAdmission,
    readSessionRootRefs: input.readSessionRootRefs ?? (() => Effect.succeed([])),
    faultLog: () => Effect.void,
    publish: (event) => {
      events.push(event);
    },
  });
  return { events, service };
};

const expectHostFailure = async <A>(effect: Effect.Effect<A, HostError>): Promise<HostError> => {
  const result = await Effect.runPromise(Effect.result(effect));
  if (result._tag === "Success") throw new Error("Expected effect to fail.");
  return result.failure;
};

const startInput: AgentSessionControlStartInput = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace-a",
  runtimeKind: "codex",
  workingDirectory: "/repo-a",
  sessionScope: { kind: "repository", workspaceId: "workspace-1" },
  systemPrompt: "Work.",
};

describe("shared live runtime across repositories", () => {
  test("lists the sessions with live work of one kind and filters a repository list by session ref", async () => {
    const { service } = createHarness();
    const running = { ...snapshot(ref("a", "session-a")), activity: "running" as const };
    const waiting = {
      ...snapshot(ref("b", "session-b")),
      activity: "waiting_for_question" as const,
    };
    const restored = snapshot(ref("b", "session-r"));
    const other = {
      ...snapshot(ref("a", "session-o", "opencode")),
      activity: "running" as const,
    };
    await Effect.runPromise(
      service.registerRuntimeAdapter(
        sharedAdapter("codex-runtime", "codex", {
          listSnapshots: () => Effect.succeed([running, waiting, restored]),
        }),
      ),
    );
    await Effect.runPromise(
      service.registerRuntimeAdapter(
        sharedAdapter("opencode-runtime", "opencode", {
          listSnapshots: () => Effect.succeed([other]),
        }),
      ),
    );

    const runtimeSessions = await Effect.runPromise(service.listRuntimeSessions("codex"));
    expect(runtimeSessions.map((session) => session.ref)).toEqual([running.ref, waiting.ref]);
    const repoA = await Effect.runPromise(
      service.list({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace-a" }),
    );
    expect(repoA.map((session) => session.ref)).toEqual([running.ref, other.ref]);
    const repoB = await Effect.runPromise(
      service.list({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace-b" }),
    );
    expect(repoB.map((session) => session.ref)).toEqual([waiting.ref, restored.ref]);
    await expect(Effect.runPromise(service.listRuntimeSessions("claude"))).resolves.toEqual([]);
  });

  test("lists an idle session that a control served, with its children, but not restored history", async () => {
    const { service } = createHarness();
    const started = snapshot(ref("a", "started"));
    const child = { ...snapshot(ref("a", "child")), parentExternalSessionId: "started" };
    const restored = snapshot(ref("a", "restored"));
    const adapter = sharedAdapter("codex-runtime", "codex", {
      listSnapshots: () => Effect.succeed([started, child, restored]),
      startSession: (input) =>
        Effect.succeed({
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "started",
          runtimeKind: "codex" as const,
          workingDirectory: input.workingDirectory,
          startedAt: "2026-07-16T10:00:00.000Z",
          status: "idle" as const,
        }),
    });
    await Effect.runPromise(service.registerRuntimeAdapter(adapter));
    expect(await Effect.runPromise(service.listRuntimeSessions("codex"))).toEqual([]);

    await Effect.runPromise(service.startSession(startInput));

    const runtimeSessions = await Effect.runPromise(service.listRuntimeSessions("codex"));
    expect(runtimeSessions.map((session) => session.ref)).toEqual([started.ref, child.ref]);
  });

  test("rejects a control with an actionable message while the kind is not ready", async () => {
    const admission = createTestRuntimeAdmissionGate();
    const { service } = createHarness({ runtimeAdmission: admission });
    const starts: AgentSessionControlStartInput[] = [];
    await Effect.runPromise(
      service.registerRuntimeAdapter(
        sharedAdapter("codex-runtime", "codex", {
          listSnapshots: () => Effect.succeed([]),
          startSession: (input) =>
            Effect.sync(() => {
              starts.push(input);
              return {
                runnerId: TEST_RUNNER_ID,
                externalSessionId: "session-1",
                runtimeKind: "codex" as const,
                workingDirectory: input.workingDirectory,
                startedAt: "2026-07-16T10:00:00.000Z",
                status: "idle" as const,
              };
            }),
        }),
      ),
    );

    const notStarted = await expectHostFailure(service.startSession(startInput));
    expect(notStarted).toMatchObject({
      _tag: "HostResourceError",
      message:
        "The codex runtime profile is not ready yet. Wait for the runtime to start, or check Diagnostics.",
    });

    admission.close("codex", {
      state: "error",
      message: "The Codex runtime stopped: exit code 1.",
      nextAction: "Restart the runtime from Diagnostics.",
    });
    const failed = await expectHostFailure(service.startSession(startInput));
    expect(failed.message).toBe(
      "The Codex runtime stopped: exit code 1. Restart the runtime from Diagnostics.",
    );
    expect(starts).toEqual([]);

    admission.open("codex");
    await expect(Effect.runPromise(service.startSession(startInput))).resolves.toMatchObject({
      externalSessionId: "session-1",
      workingDirectory: "/repo-a",
    });
    expect(starts).toEqual([startInput]);
  });

  test("admits model and title updates only while the kind accepts controls", async () => {
    const admission = createTestRuntimeAdmissionGate();
    const { service } = createHarness({ runtimeAdmission: admission });
    const calls: string[] = [];
    await Effect.runPromise(
      service.registerRuntimeAdapter(
        sharedAdapter("codex-runtime", "codex", {
          listSnapshots: () => Effect.succeed([]),
          updateSessionModel: () => Effect.sync(() => void calls.push("model")),
          updateSessionTitle: () =>
            Effect.sync(() => {
              calls.push("title");
              return { status: "renamed" as const };
            }),
        }),
      ),
    );
    const sessionRef = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-a",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo-a",
      externalSessionId: "session-1",
    };
    const modelInput = {
      ...sessionRef,
      sessionScope: { kind: "repository" as const, workspaceId: "workspace-1" },
      model: null,
    };
    const titleInput = { ...sessionRef, title: "Renamed" };

    // A lifecycle action holds the kind, so it must not detach the adapter under these updates.
    admission.close("codex", {
      state: "restarting",
      message: "The Codex runtime is restarting.",
      nextAction: "Wait for the runtime to become ready.",
    });
    for (const update of [
      service.updateSessionModel(modelInput),
      service.updateSessionTitle(titleInput),
    ]) {
      expect((await expectHostFailure(update)).message).toBe(
        "The Codex runtime is restarting. Wait for the runtime to become ready.",
      );
    }
    expect(calls).toEqual([]);

    admission.open("codex");
    await Effect.runPromise(service.updateSessionModel(modelInput));
    await Effect.runPromise(service.updateSessionTitle(titleInput));
    expect(calls).toEqual(["model", "title"]);
  });

  test("runtime release publishes removals for the sessions of every repository", async () => {
    const { events, service } = createHarness();
    const first = snapshot(ref("a", "session-a"));
    const second = snapshot(ref("b", "session-b"));
    await Effect.runPromise(
      service.registerRuntimeAdapter(
        sharedAdapter("codex-runtime", "codex", {
          listSnapshots: () => Effect.succeed([first, second]),
          releaseRuntime: () => Effect.succeed([first.ref, second.ref]),
        }),
      ),
    );
    await Effect.runPromise(
      service.refresh({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace-a" }),
    );
    await Effect.runPromise(
      service.refresh({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace-b" }),
    );
    events.length = 0;

    await expect(Effect.runPromise(service.releaseRuntime("codex-runtime"))).resolves.toEqual([
      first.ref,
      second.ref,
    ]);

    expect(events).toEqual([
      { type: "session_removed", ref: first.ref, sequence: 5 },
      { type: "session_removed", ref: second.ref, sequence: 6 },
    ]);
    await expect(
      Effect.runPromise(service.list({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace-a" })),
    ).resolves.toEqual([]);
    await expect(
      Effect.runPromise(service.list({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace-b" })),
    ).resolves.toEqual([]);
  });

  test("resets every observed repository when the detach read fails", async () => {
    const { events, service } = createHarness();
    const first = snapshot(ref("a", "session-a"));
    const second = snapshot(ref("b", "session-b"));
    let readFails = false;
    await Effect.runPromise(
      service.registerRuntimeAdapter(
        sharedAdapter("codex-runtime", "codex", {
          listSnapshots: () =>
            readFails
              ? Effect.fail(
                  new HostOperationError({ operation: "test.list", message: "detach read failed" }),
                )
              : Effect.succeed([first, second]),
          releaseRuntime: () => Effect.succeed([first.ref, second.ref]),
        }),
      ),
    );
    await Effect.runPromise(
      service.refresh({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace-a" }),
    );
    await Effect.runPromise(
      service.refresh({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace-c" }),
    );
    readFails = true;
    events.length = 0;

    await expect(Effect.runPromise(service.releaseRuntime("codex-runtime"))).rejects.toThrow(
      "detach read failed",
    );

    expect(events.filter((event) => event.type === "session_removed")).toEqual([
      { type: "session_removed", ref: first.ref, sequence: 5 },
      { type: "session_removed", ref: second.ref, sequence: 6 },
    ]);
    // Observed repositories and the repositories of released refs all get a fresh snapshot.
    expect(events.filter((event) => event.type === "snapshot")).toMatchObject([
      {
        type: "snapshot",
        messageQueues: [],
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-a",
        sessions: [],
        sequence: 7,
      },
      {
        type: "snapshot",
        messageQueues: [],
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-c",
        sessions: [],
        sequence: 8,
      },
      {
        type: "snapshot",
        messageQueues: [],
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-b",
        sessions: [],
        sequence: 9,
      },
    ]);
  });

  test("registration refreshes every repository observed before the runtime started", async () => {
    const codexRootA: AgentSessionAuthorizedRoot = {
      ...ref("a", "root-a"),
      sessionScope: { kind: "repository", workspaceId: "workspace-1" },
    };
    const opencodeRootA: AgentSessionAuthorizedRoot = {
      ...ref("a", "root-o", "opencode"),
      sessionScope: { kind: "repository", workspaceId: "workspace-1" },
    };
    const codexRootB: AgentSessionAuthorizedRoot = {
      ...ref("b", "root-b"),
      sessionScope: { kind: "repository", workspaceId: "workspace-1" },
    };
    const rootsByWorkspace = new Map([
      ["workspace-a", [codexRootA, opencodeRootA]],
      ["workspace-b", [codexRootB]],
    ]);
    const { events, service } = createHarness({
      readSessionRootRefs: (scope) => Effect.succeed(rootsByWorkspace.get(scope.workspaceId) ?? []),
    });
    await Effect.runPromise(
      service.refresh({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace-a" }),
    );
    await Effect.runPromise(
      service.refresh({ runnerId: TEST_RUNNER_ID, workspaceId: "workspace-b" }),
    );
    const refreshed: Array<RunnerWorkspaceRef & { roots: AgentSessionAuthorizedRoot[] }> = [];
    const restored = snapshot(ref("b", "root-b"));
    events.length = 0;

    await Effect.runPromise(
      service.registerRuntimeAdapter(
        sharedAdapter("codex-runtime", "codex", {
          refreshSnapshots: (scope, roots = []) =>
            Effect.sync(() => {
              refreshed.push({ ...scope, roots });
            }),
          listSnapshots: () => Effect.succeed([restored]),
        }),
      ),
    );

    expect(refreshed).toEqual([
      { runnerId: TEST_RUNNER_ID, workspaceId: "workspace-a", roots: [codexRootA] },
      { runnerId: TEST_RUNNER_ID, workspaceId: "workspace-b", roots: [codexRootB] },
    ]);
    expect(events).toMatchObject([{ type: "session_upsert", session: restored }]);
  });
  test("a failed native release stays owned and the next release retries it", async () => {
    const { events, service } = createHarness();
    const detached = snapshot(ref("a", "session-a"));
    const lateRef = ref("b", "session-late");
    let nativeReleases = 0;
    await Effect.runPromise(
      service.registerRuntimeAdapter(
        sharedAdapter("codex-runtime", "codex", {
          listSnapshots: () => Effect.succeed([detached]),
          releaseRuntime: () =>
            Effect.suspend(() => {
              nativeReleases += 1;
              return nativeReleases === 1
                ? Effect.fail(
                    new HostOperationError({ operation: "test.release", message: "child alive" }),
                  )
                : Effect.succeed([detached.ref, lateRef]);
            }),
        }),
      ),
    );
    events.length = 0;

    const failure = await expectHostFailure(service.releaseRuntime("codex-runtime"));
    expect(failure.message).toContain("adapter cleanup");
    expect(failure.message).toContain("child alive");
    expect(events).toEqual([{ type: "session_removed", ref: detached.ref, sequence: 2 }]);

    await expect(Effect.runPromise(service.releaseRuntime("codex-runtime"))).resolves.toEqual([
      detached.ref,
      lateRef,
    ]);
    expect(nativeReleases).toBe(2);
    expect(events).toEqual([
      { type: "session_removed", ref: detached.ref, sequence: 2 },
      { type: "session_removed", ref: lateRef, sequence: 3 },
    ]);
    await expect(Effect.runPromise(service.releaseRuntime("codex-runtime"))).resolves.toEqual([]);
    expect(nativeReleases).toBe(2);
  });

  test("a concurrent release waits for the release in progress and gets its failure", async () => {
    const { service } = createHarness();
    const detached = snapshot(ref("a", "session-a"));
    const firstRelease = Deferred.makeUnsafe<void>();
    let nativeReleases = 0;
    await Effect.runPromise(
      service.registerRuntimeAdapter(
        sharedAdapter("opencode-runtime", "opencode", {
          listSnapshots: () => Effect.succeed([detached]),
          releaseRuntime: () =>
            Effect.suspend(() => {
              nativeReleases += 1;
              return nativeReleases === 1
                ? Deferred.await(firstRelease).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new HostOperationError({
                          operation: "test.release",
                          message: "child alive",
                        }),
                      ),
                    ),
                  )
                : Effect.succeed([detached.ref]);
            }),
        }),
      ),
    );

    const first = Effect.runPromise(Effect.flip(service.releaseRuntime("opencode-runtime")));
    await Bun.sleep(0);
    const concurrent = Effect.runPromise(Effect.flip(service.releaseRuntime("opencode-runtime")));
    await Bun.sleep(0);
    expect(nativeReleases).toBe(1);
    await Effect.runPromise(Deferred.succeed(firstRelease, undefined));

    const [firstFailure, concurrentFailure] = await Promise.all([first, concurrent]);
    expect(concurrentFailure).toBe(firstFailure);
    expect(firstFailure.message).toContain("child alive");

    await expect(Effect.runPromise(service.releaseRuntime("opencode-runtime"))).resolves.toEqual([
      detached.ref,
    ]);
    expect(nativeReleases).toBe(2);
  });
});
