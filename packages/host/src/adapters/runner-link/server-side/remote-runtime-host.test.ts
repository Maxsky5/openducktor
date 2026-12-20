import { afterEach, describe, expect, test } from "bun:test";
import type { RuntimeSettingsApplication } from "@openducktor/contracts";
import type { RuntimeProfileChange } from "@openducktor/contracts/runner-link";
import { NAMING_ANSWER_SCHEMAS } from "@openducktor/workflows";
import { Deferred, Effect, Fiber } from "effect";
import { z } from "zod";
import type { RuntimeSettingsChangePort } from "../../../application/runtimes/host-runtime-service";
import type { NodeRunnerRuntimeHost } from "../../../interface/runner-link/runner/runtime-host-operation-handlers";
import { HostInvariantError } from "../../../effect/host-errors";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { testRunnerLiveDeps } from "../../../test-support/runner-live-deps";
import { TEST_RUNNER_MCP_BRIDGE_STATUS } from "../../../test-support/runner-machine-test-ports";
import {
  createRemoteRuntimeSettingsChanges,
  createRemoteTextGeneration,
} from "./remote-runtime-host";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const links: RunnerCoreLink[] = [];

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

type LiveOverrides = Parameters<typeof testRunnerLiveDeps>[0];

const base = testRunnerLiveDeps({
  // SAFETY: these tests call no live session operation, so the runner never reads the live state.
  live: {} as LiveOverrides["live"],
  resolveSessionProfileId: () => Effect.die(new Error("The test resolves no profile.")),
});

/** A runner core whose shared runtimes have the given parts. */
const openRunner = async (runtimeHost: Partial<NodeRunnerRuntimeHost>) => {
  const link = await openRunnerCoreLink({}, () => ({
    ...base,
    runtimeHost: { ...base.runtimeHost, ...runtimeHost },
  }));
  links.push(link);
  return link;
};

const change: RuntimeProfileChange = {
  currentProfiles: [],
  nextProfiles: [],
  secretChangedProfileIds: [],
};

const applied: RuntimeSettingsApplication[] = [
  { kind: "opencode", effect: "start", outcome: "applied", message: null },
];

/**
 * A settings change port that records the steps of each change. `released` completes when the
 * runner ends the reservation, which comes after the cancel of the server.
 */
const recordingChanges = (
  steps: string[],
  released = Deferred.makeUnsafe<void>(),
): RuntimeSettingsChangePort => ({
  preview: () => Effect.succeed(null),
  withChange: (_change, use) =>
    Effect.sync(() => steps.push("reserve")).pipe(
      Effect.andThen(
        use({
          check: (confirmation) =>
            Effect.sync(() => {
              steps.push(`check:${confirmation ?? "none"}`);
              return {
                type: "accepted" as const,
                apply: Effect.sync(() => {
                  steps.push("apply");
                  return applied;
                }),
              };
            }),
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => steps.push("release")).pipe(
          Effect.andThen(Deferred.succeed(released, undefined)),
        ),
      ),
    ),
});

describe("runtime settings changes over the runner link", () => {
  test("hold the reservation of the runner from the check to the apply of the server", async () => {
    const steps: string[] = [];
    const released = Deferred.makeUnsafe<void>();
    const link = await openRunner({ settingsChanges: recordingChanges(steps, released) });
    const changes = createRemoteRuntimeSettingsChanges(link.runner);

    const result = await run(
      changes.withChange(change, (session) =>
        session.check("reviewed").pipe(
          Effect.tap(() => Effect.sync(() => steps.push("write"))),
          Effect.flatMap((checked) =>
            checked.type === "accepted" ? checked.apply : Effect.succeed([]),
          ),
        ),
      ),
    );

    expect(result).toEqual(applied);
    await run(Deferred.await(released));
    expect(steps).toEqual(["reserve", "check:reviewed", "write", "apply", "release"]);
  });

  /** Starts a save that holds its reservation until the test ends it. */
  const holdChange = async () => {
    const steps: string[] = [];
    const released = Deferred.makeUnsafe<void>();
    const reserved = Deferred.makeUnsafe<void>();
    const link = await openRunner({ settingsChanges: recordingChanges(steps, released) });
    const save = Effect.runFork(
      createRemoteRuntimeSettingsChanges(link.runner).withChange(change, () =>
        Deferred.succeed(reserved, undefined).pipe(Effect.andThen(Effect.never)),
      ),
    );
    await run(Deferred.await(reserved));
    return { link, save, steps, released };
  };

  test("end the reservation of the runner when the server interrupts the save", async () => {
    const { save, steps, released } = await holdChange();

    await run(Fiber.interrupt(save));

    await run(Deferred.await(released));
    expect(steps).toEqual(["reserve", "release"]);
  });

  test("end the reservation of the runner when the link closes", async () => {
    const { link, steps, released } = await holdChange();

    link.close();

    await run(Deferred.await(released));
    expect(steps).toEqual(["reserve", "release"]);
  });
});

describe("runtime lifecycle over the runner link", () => {
  test("start the runtimes once and read their snapshot with the MCP bridge on the runner", async () => {
    const started: string[] = [];
    const link = await openRunnerCoreLink({}, () => ({
      ...base,
      autoResume: {
        ...base.autoResume,
        initialize: () => Effect.sync(() => void started.push("auto_resume")),
      },
      composerPredictions: {
        ...base.composerPredictions,
        initialize: () => Effect.sync(() => void started.push("composer_predictions")),
      },
      runtimeHost: {
        ...base.runtimeHost,
        runtime: {
          ...base.runtimeHost.runtime,
          initialize: () => Effect.sync(() => void started.push("runtimes")),
          snapshot: () => Effect.succeed({ hostInstanceId: "host-1", runtimes: [] }),
        },
      },
    }));
    links.push(link);

    await run(link.runner.invoke("lifecycle.start", {}));
    // A second host start reads the settings again, but does not start the runtimes. The runtimes
    // read the prediction setting when they start, so it loads first.
    await run(link.runner.invoke("lifecycle.start", {}));
    expect(started).toEqual([
      "auto_resume",
      "composer_predictions",
      "runtimes",
      "auto_resume",
      "composer_predictions",
    ]);
    expect(
      await run(link.relayCommand("runtime_status", { runnerId: link.runner.runnerId })),
    ).toEqual({
      hostInstanceId: "host-1",
      runtimes: [],
      mcpBridge: TEST_RUNNER_MCP_BRIDGE_STATUS,
    });
  });
});

describe("text generation over the runner link", () => {
  const input = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "repo",
    repoPath: "/repo",
    model: { runtimeKind: "opencode" as const, providerId: "openai", modelId: "gpt-5" },
    instructions: "Name it.",
    prompt: "Fix the login form.",
  };

  test("generate a JSON answer with the schema of its name on the runner", async () => {
    const schemas: z.ZodType[] = [];
    const link = await openRunner({
      textGeneration: {
        generate: () => Effect.die(new Error("The test generates no text.")),
        generateJson: (request) =>
          Effect.sync(() => {
            schemas.push(request.answerSchema);
            return request.answerSchema.parse({ title: "Fix login" });
          }),
      },
    });

    const answer = await run(
      createRemoteTextGeneration(link.runner).generateJson({
        ...input,
        answerSchema: NAMING_ANSWER_SCHEMAS.title,
      }),
    );

    expect(answer).toEqual({ title: "Fix login" });
    expect(schemas).toEqual([NAMING_ANSWER_SCHEMAS.title]);
  });

  test("refuse an answer schema without a name before it calls the runner", async () => {
    const link = await openRunner({});

    const failure = await run(
      Effect.flip(
        createRemoteTextGeneration(link.runner).generateJson({
          ...input,
          answerSchema: z.strictObject({ other: z.string() }),
        }),
      ),
    );

    expect(failure).toBeInstanceOf(HostInvariantError);
  });
});
