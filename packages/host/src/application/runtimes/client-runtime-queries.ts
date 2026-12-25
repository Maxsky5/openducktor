import {
  resolveRuntimeProfileId,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { AgentRuntimeQueryPort } from "../../ports/agent-runtime-query-port";
import type { RuntimeQueryError } from "../../ports/runtime-query-error";
import type { RuntimeRegistryPort } from "../../ports/runtime-registry-port";

type RuntimeInput = {
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
};

/**
 * The runtime reads for the client commands, which hold no lock. They wait for the first start of
 * their runtime. A host service can hold a lock, so it uses `queries` and fails at once.
 */
export const createClientRuntimeQueries = (
  queries: AgentRuntimeQueryPort,
  runtimeRegistry: Pick<RuntimeRegistryPort, "requireReady">,
): AgentRuntimeQueryPort => {
  /**
   * These profiles were ready once, so a later read makes no readiness call. A read of another
   * profile makes one each time.
   */
  const started = new Set<RuntimeProfileId>();
  const waitForFirstStart = ({ runtimeKind, runtimeProfileId }: RuntimeInput) =>
    Effect.suspend(() => {
      const profileId = resolveRuntimeProfileId(runtimeKind, runtimeProfileId);
      if (started.has(profileId)) return Effect.void;
      return runtimeRegistry.requireReady(profileId, { waitForFirstStart: true }).pipe(
        Effect.tap(() => Effect.sync(() => started.add(profileId))),
        // The read reports an unavailable runtime with its own error.
        Effect.ignore,
      );
    });
  const afterFirstStart =
    <Input extends RuntimeInput, Result>(
      read: (input: Input) => Effect.Effect<Result, RuntimeQueryError>,
    ) =>
    (input: Input) =>
      Effect.andThen(waitForFirstStart(input), read(input));
  return {
    loadRuntimeCatalog: afterFirstStart(queries.loadRuntimeCatalog),
    searchFiles: afterFirstStart(queries.searchFiles),
    loadSessionHistory: afterFirstStart(queries.loadSessionHistory),
    loadSessionTodos: afterFirstStart(queries.loadSessionTodos),
    loadSessionMcpServers: afterFirstStart(queries.loadSessionMcpServers),
    loadSessionDiff: afterFirstStart(queries.loadSessionDiff),
    loadFileStatus: afterFirstStart(queries.loadFileStatus),
  };
};
