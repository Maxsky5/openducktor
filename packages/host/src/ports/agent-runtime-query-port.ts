import type { AgentSessionLiveRef, AgentRuntimeCatalog } from "@openducktor/contracts";
import type {
  AgentCatalogPort,
  AgentSessionHistoryPort,
  AgentSessionMcpStatusPort,
  LoadAgentRuntimeCatalogInput,
  UsageLimitRecovery,
  UsageLimitStop,
} from "@openducktor/core";
import type { Effect } from "effect";
import type { RuntimeQueryError } from "./runtime-query-error";

export type NativeAgentRuntimeQueries = AgentCatalogPort &
  AgentSessionHistoryPort &
  AgentSessionMcpStatusPort;

type NativeQueryResponse<Method extends keyof NativeAgentRuntimeQueries> = Awaited<
  ReturnType<NativeAgentRuntimeQueries[Method]>
>;

/** Native reads as Effects. Failures keep the adapter cause. */
type NativeAgentRuntimeQueryPort = {
  readonly [Method in keyof NativeAgentRuntimeQueries]: (
    input: Parameters<NativeAgentRuntimeQueries[Method]>[0],
  ) => Effect.Effect<NativeQueryResponse<Method>, RuntimeQueryError>;
};

type HostQueryResponse<Method extends keyof NativeAgentRuntimeQueries> =
  Method extends "loadRuntimeCatalog" ? AgentRuntimeCatalog : NativeQueryResponse<Method>;

type HostQueryInput<Method extends keyof NativeAgentRuntimeQueries> =
  Method extends "loadRuntimeCatalog"
    ? Omit<LoadAgentRuntimeCatalogInput, "workingDirectory"> & {
        /** Absent only for a No project draft. */
        readonly workingDirectory?: string | undefined;
      }
    : Parameters<NativeAgentRuntimeQueries[Method]>[0];

/** Application reads. Catalog failures carry user-facing messages. */
export type AgentRuntimeQueryPort = {
  readonly [Method in keyof NativeAgentRuntimeQueries]: (
    input: HostQueryInput<Method>,
  ) => Effect.Effect<HostQueryResponse<Method>, RuntimeQueryError>;
};

export type ReadLatestUsageLimitStop = (
  input: AgentSessionLiveRef,
) => Effect.Effect<UsageLimitStop | null, RuntimeQueryError>;

export type AgentRuntimeQueryAdapterPort = NativeAgentRuntimeQueryPort & {
  readonly resolveSessionParent: (
    input: AgentSessionLiveRef,
  ) => Effect.Effect<string | null, RuntimeQueryError>;
  /**
   * Creates the read of one rebuild. The read returns the usage-limit stop of the latest turn of a
   * root session from runtime history, or `null`. The reads of one reader can share one listing of
   * the saved sessions, so create a reader for each rebuild and do not keep it. A runtime without
   * `supportsUsageLimitAutoResume` fails each read with `unsupported_operation`.
   */
  readonly createUsageLimitStopReader: () => ReadLatestUsageLimitStop;
  /**
   * Reads, just before an automatic resume, whether the account can work again. A runtime
   * without `supportsUsageLimitAutoResume` fails with `unsupported_operation`.
   */
  readonly readUsageLimitRecovery: (
    input: AgentSessionLiveRef,
  ) => Effect.Effect<UsageLimitRecovery, RuntimeQueryError>;
};
