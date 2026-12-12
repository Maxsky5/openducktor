import type {
  AgentSessionLiveAdapterPort,
  AgentSessionLiveAdapterRegistryPort,
} from "../../ports/agent-session-live-adapter-port";
import type {
  RuntimeQueryAdapter,
  RuntimeQueryAdapterRegistry,
} from "../../ports/runtime-query-adapter-port";
import { Effect } from "effect";
import type { DeniedToolPartRecords } from "../agent-sessions/denied-tool-part-records";
import {
  createSessionProfileResolver,
  type SessionProfileIdLookup,
} from "../agent-sessions/session-profile-resolver";
import { toCatalogResponse } from "./agent-runtime-catalog-response";

/** The reads of one runtime adapter of this runner. */
const runtimeQueryAdapterOf = (
  adapter: AgentSessionLiveAdapterPort,
  deniedToolParts: Pick<DeniedToolPartRecords, "apply">,
): RuntimeQueryAdapter => {
  const { queries } = adapter;
  return {
    binding: {
      runtimeKind: adapter.binding.runtimeKind,
      runtimeProfileId: adapter.binding.runtimeProfileId,
      runtimeId: adapter.binding.runtimeId,
    },
    readSnapshot: adapter.readSnapshot,
    queries: {
      ...queries,
      loadRuntimeCatalog: (input, runtimeLabel) =>
        queries
          .loadRuntimeCatalog(input)
          .pipe(
            Effect.map((catalogRead) =>
              toCatalogResponse(catalogRead, { descriptor: { label: runtimeLabel } }),
            ),
          ),
      loadSessionHistory: (input, { withDeniedToolParts }) =>
        queries
          .loadSessionHistory(input)
          .pipe(
            Effect.map((history) =>
              withDeniedToolParts
                ? deniedToolParts.apply(input, history, input.limit !== undefined)
                : history,
            ),
          ),
    },
  };
};

/** The runtime adapters of this runner, with the live denials of the runner in history reads. */
export const createRuntimeQueryAdapters = (dependencies: {
  adapterRegistry: AgentSessionLiveAdapterRegistryPort;
  deniedToolParts: Pick<DeniedToolPartRecords, "apply">;
  resolveSessionProfileId?: SessionProfileIdLookup | undefined;
}): RuntimeQueryAdapterRegistry => {
  const resolver = createSessionProfileResolver({
    lookupPersisted: dependencies.resolveSessionProfileId,
  });
  return {
    resolveForScope: (scope) =>
      dependencies.adapterRegistry
        .resolveForScope(scope)
        .pipe(
          Effect.map((adapter) => runtimeQueryAdapterOf(adapter, dependencies.deniedToolParts)),
        ),
    findOwnerProfileId: (ref) =>
      resolver.findOwnerProfileId(ref, {
        adapterRegistry: dependencies.adapterRegistry,
        probeParents: true,
      }),
  };
};
