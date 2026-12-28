import type {
  RunnerRegistration,
  RunnerCredential,
  RunnersListResult,
  RunnerSummary,
  RunnerTokenIssued,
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
  isCurrent(connection: RunnerConnection): boolean;
};
export type RunnerManagementPort = Pick<RunnerRegistrationPort, "listTokens" | "revokeToken"> & {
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
export const runnerRequired = (operation = "runners.select") =>
  new HostOperationError({
    operation,
    message: `Select an online runner for ${operation}. Attach a checkout in Settings if needed.`,
  });
export const selectedRunner = Effect.flatMap(CurrentRunner, (connection) =>
  connection ? Effect.succeed(connection) : Effect.fail(runnerRequired()),
);
export const selectedRunnerId = Effect.map(
  selectedRunner,
  (connection) => connection.authority.runnerId,
);

/** A runner service knows its own ID. A server service reads the ID pinned for this call. */
export type RunnerIdSource = string | typeof selectedRunnerId;
export const readRunnerId = (source: RunnerIdSource) =>
  Effect.isEffect(source) ? source : Effect.succeed(source);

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

export const onlineCheckoutIds = (registry: RunnerRegistryPort, workspaceId: string) =>
  checkoutCandidates(registry, workspaceId).pipe(
    Effect.map((candidates) =>
      candidates.filter((row) => row.status === "online").map(({ runnerId }) => runnerId),
    ),
  );
