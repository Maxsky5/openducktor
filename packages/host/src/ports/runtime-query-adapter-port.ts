import type {
  AgentRuntimeCatalog,
  AgentSessionLiveReadResult,
  AgentSessionLiveRef,
  RuntimeProfileId,
} from "@openducktor/contracts";
import type { LoadAgentRuntimeCatalogInput } from "@openducktor/core";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";
import type { AgentRuntimeQueryAdapterPort } from "./agent-runtime-query-port";
import type { AgentSessionLiveAdapterScope } from "./agent-session-live-adapter-port";
import type { RuntimeQueryError } from "./runtime-query-error";

/** The runtime adapter of one started runtime. A new runtime of the profile gets a new `runtimeId`. */
type RuntimeQueryAdapterBinding = {
  readonly runtimeKind: AgentSessionLiveRef["runtimeKind"];
  readonly runtimeProfileId: RuntimeProfileId;
  readonly runtimeId: string;
};

/** The reads of a runtime adapter that runtime queries use. */
export type RuntimeQueryAdapter = {
  readonly binding: RuntimeQueryAdapterBinding;
  readonly readSnapshot: (
    ref: AgentSessionLiveRef,
  ) => Effect.Effect<AgentSessionLiveReadResult, HostError>;
  readonly queries: Pick<
    AgentRuntimeQueryAdapterPort,
    | "searchFiles"
    | "loadSessionTodos"
    | "loadSessionMcpServers"
    | "loadSessionDiff"
    | "loadFileStatus"
    | "resolveSessionParent"
  > & {
    /** The catalog of the runtime, with each failed surface named for `runtimeLabel`. */
    readonly loadRuntimeCatalog: (
      input: LoadAgentRuntimeCatalogInput,
      runtimeLabel: string,
    ) => Effect.Effect<AgentRuntimeCatalog, RuntimeQueryError>;
    /** The runtime history. `withDeniedToolParts` adds the live denials that history does not keep. */
    readonly loadSessionHistory: (
      input: Parameters<AgentRuntimeQueryAdapterPort["loadSessionHistory"]>[0],
      options: { readonly withDeniedToolParts: boolean },
    ) => ReturnType<AgentRuntimeQueryAdapterPort["loadSessionHistory"]>;
  };
};

/** The runtime adapters of a runner, as runtime queries read them. */
export type RuntimeQueryAdapterRegistry = {
  readonly resolveForScope: (
    scope: AgentSessionLiveAdapterScope,
  ) => Effect.Effect<RuntimeQueryAdapter, HostError>;
  /**
   * The runtime profile that owns a session: its saved profile, else the profile of a runtime that
   * runs the session or one of its ancestors.
   */
  readonly findOwnerProfileId: (
    ref: Pick<
      AgentSessionLiveRef,
      "runnerId" | "workspaceId" | "runtimeKind" | "externalSessionId"
    > & {
      readonly workingDirectory?: string | undefined;
    },
  ) => Effect.Effect<RuntimeProfileId | null, HostError>;
};
