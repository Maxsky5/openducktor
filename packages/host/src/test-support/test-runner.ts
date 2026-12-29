import { Effect, Redacted } from "effect";
import { type RunnerConnection, withRunner } from "../ports/runner-registry-port";
import { TEST_RUNNER_ID } from "./runner-id";
import { unexpectedEffectCall, unexpectedSyncCall } from "./service-test-doubles";

/** A connected runner that expects no call of its link. */
export const createTestRunnerConnection = (runnerId = TEST_RUNNER_ID): RunnerConnection => ({
  authority:
    runnerId === TEST_RUNNER_ID
      ? { runnerId, kind: "embedded" }
      : { runnerId, kind: "remote", proof: Redacted.make("test") },
  instanceId: crypto.randomUUID(),
  capabilities: [],
  link: {
    runner: {
      runnerId,
      invoke: unexpectedEffectCall("runner", "invoke"),
      readError: () => unexpectedSyncCall("runner", "readError"),
    },
    relayCommand: unexpectedEffectCall("runner", "relayCommand"),
    exchange: unexpectedEffectCall("runner", "exchange"),
    awaitJournalApplied: unexpectedEffectCall("runner", "awaitJournalApplied"),
  },
  close: () => {},
});

const testRunner = createTestRunnerConnection();

/** Selects the test runner for `work`, as the command router selects the runner of a command. */
export const onTestRunner = <A, E, R>(work: Effect.Effect<A, E, R>) => withRunner(testRunner, work);

export const runOnTestRunner = <A, E>(work: Effect.Effect<A, E>, options?: Effect.RunOptions) =>
  Effect.runPromise(onTestRunner(work), options);

/** Selects the test runner, or another connected runner, for each call of `service`. */
export const serviceOnTestRunner = <Service extends object>(
  service: Service,
  connection = testRunner,
): Service =>
  // SAFETY: Each method keeps its arguments and its result. Only the context of its effect changes.
  Object.fromEntries(
    Object.entries(service).map(([name, member]) => [
      name,
      member instanceof Function
        ? (...args: unknown[]) => {
            const result: unknown = member(...args);
            return Effect.isEffect(result) ? withRunner(connection, result) : result;
          }
        : member,
    ]),
  ) as Service;
