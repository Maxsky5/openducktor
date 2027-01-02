import {
  runnerSupportsWorkspace,
  type RunnerCredential,
  type RunnerRegistration,
  type RunnersListResult,
  type RunnerSummary,
  type RunnerTokenIssued,
} from "@openducktor/contracts";
import { runnerCandidates } from "@openducktor/core";
import { Context, Effect } from "effect";
import { HostOperationError, type HostError } from "../effect/host-errors";
import type { RunnerAuthority, RunnerRegistrationPort } from "./runner-registration-port";
import type { RunnerLinkPort } from "./runner-port";

type RunnerTarget = { runnerId: string; workspaceId?: string | undefined };
export type RunnerConnection = {
  readonly authority: RunnerAuthority;
  readonly instanceId: string;
  readonly capabilities: readonly string[];
  readonly link: RunnerLinkPort;
  advanceCommitted?(cursor: number): void;
  close(): void;
};
export type RunnerRegistryPort = {
  list(): Effect.Effect<RunnersListResult, HostError>;
  listBindings: RunnerRegistrationPort["listBindings"];
  resolve(target: RunnerTarget, capability?: string): Effect.Effect<RunnerConnection, HostError>;
  check(connection: RunnerConnection, workspaceId?: string): Effect.Effect<void, HostError>;
  /**
   * The check of a host event. A session streams many events, so it reads the saved binding of a
   * workspace once, until a binding changes. A revoked runner loses its link.
   */
  checkEvent(connection: RunnerConnection, workspaceId?: string): Effect.Effect<void, HostError>;
  isCurrent(connection: RunnerConnection): boolean;
};
export type RunnerManagementPort = Pick<
  RunnerRegistrationPort,
  "listTokens" | "revokeToken" | "previewForget" | "forget"
> & {
  list: RunnerRegistryPort["list"];
  rename(runnerId: string, name: string): Effect.Effect<RunnerSummary, HostError>;
  revoke(runnerId: string): Effect.Effect<void, HostError>;
  issueToken(targetRunnerId?: string): Effect.Effect<RunnerTokenIssued, HostError>;
  redeem(
    token: string,
    registration: RunnerRegistration,
  ): Effect.Effect<RunnerCredential, HostError>;
};

/** Each operation keeps its original generation, including across nested asynchronous calls. */
export const CurrentRunner = Context.Reference<RunnerConnection | null>(
  "openducktor/CurrentRunner",
  { defaultValue: () => null },
);
export type RunOnRunner = <A>(
  runnerId: string,
  work: Effect.Effect<A, HostError>,
) => Effect.Effect<A, HostError>;

export const withRunner = <A, E, R>(connection: RunnerConnection, work: Effect.Effect<A, E, R>) =>
  Effect.provideService(work, CurrentRunner, connection);
/** Runs work on a runner. Work that already runs on it keeps its connection. */
export const createRunOnRunner =
  (registry: Pick<RunnerRegistryPort, "resolve">): RunOnRunner =>
  (runnerId, work) =>
    Effect.gen(function* () {
      const pinned = yield* CurrentRunner;
      if (pinned?.authority.runnerId === runnerId) return yield* work;
      return yield* withRunner(yield* registry.resolve({ runnerId }), work);
    });
export const runnerRequired = (operation = "runners.select") =>
  new HostOperationError({
    operation,
    message: `Select an online runner for ${operation}. Set up the repository under Runners if needed.`,
  });
export const selectedRunner = Effect.flatMap(CurrentRunner, (connection) =>
  connection ? Effect.succeed(connection) : Effect.fail(runnerRequired()),
);
export const selectedRunnerId = Effect.map(
  selectedRunner,
  (connection) => connection.authority.runnerId,
);

export const checkoutCandidates = (registry: RunnerRegistryPort, workspaceId: string) =>
  Effect.gen(function* () {
    const [bindings, { runners }] = yield* Effect.all(
      [registry.listBindings({ workspaceId }), registry.list()],
      {
        concurrency: 2,
      },
    );
    return runnerCandidates(runners, bindings);
  });

/**
 * The online runners for a read over all runners of a workspace. A runner without session folders
 * has no session of No project, so such a read leaves it out. An explicit use of it still fails.
 */
export const onlineCheckouts = (registry: RunnerRegistryPort, workspaceId: string) =>
  checkoutCandidates(registry, workspaceId).pipe(
    Effect.map((candidates) =>
      candidates.filter(
        (runner) => runner.status === "online" && runnerSupportsWorkspace(runner, workspaceId),
      ),
    ),
  );

export const onlineCheckoutIds = (registry: RunnerRegistryPort, workspaceId: string) =>
  onlineCheckouts(registry, workspaceId).pipe(
    Effect.map((runners) => runners.map(({ runnerId }) => runnerId)),
  );
