import type {
  OpencodeSessionContextUsage,
  OpencodeSessionRuntimeSignal,
} from "@openducktor/adapters-opencode-sdk";
import {
  type AgentSessionContextUsage,
  type AgentSessionLiveRef,
  type AgentSessionLiveSnapshot,
  agentSessionContextUsageSchema,
  type RuntimeInstanceSummary,
  type RuntimeProfileId,
  type RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { runnerWorkspaceKey } from "@openducktor/core";
import { Effect } from "effect";
import type { z } from "zod";
import {
  type HostError,
  type HostErrorDetails,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import type { AgentSessionLiveAdapterChange } from "../../ports/agent-session-live-adapter-port";

export type OpenCodeRuntimeInstance = RuntimeInstanceSummary & {
  readonly kind: "opencode";
  readonly runtimeProfileId: RuntimeProfileId;
  readonly runtimeRoute: { readonly type: "local_http"; readonly endpoint: string };
};

type OpenCodeRuntimeValidationDetails =
  | {
      readonly runtimeId: string;
      readonly runtimeKind: Exclude<RuntimeInstanceSummary["kind"], "opencode">;
    }
  | {
      readonly runtimeId: string;
      readonly runtimeRoute: RuntimeInstanceSummary["runtimeRoute"]["type"];
    }
  | {
      readonly runtimeId: string;
    };

const isOpenCodeRuntimeInstance = (
  runtime: RuntimeInstanceSummary,
): runtime is OpenCodeRuntimeInstance =>
  runtime.kind === "opencode" &&
  runtime.runtimeRoute.type === "local_http" &&
  runtime.runtimeProfileId !== undefined;

export const refsEqual = (left: AgentSessionLiveRef, right: AgentSessionLiveRef): boolean =>
  left.runnerId === right.runnerId &&
  left.workspaceId === right.workspaceId &&
  left.runtimeKind === right.runtimeKind &&
  left.workingDirectory === right.workingDirectory &&
  left.externalSessionId === right.externalSessionId;

/** The directories of each loaded catalog, by `runnerWorkspaceKey` of the workspace checkout. */
type OpenCodeCatalogDirectories = ReadonlyMap<
  string,
  { readonly scope: RunnerWorkspaceRef; readonly directories: ReadonlySet<string> }
>;

export const toRuntimeSignalChanges = (
  signal: Extract<OpencodeSessionRuntimeSignal, { type: "catalog_invalidated" | "runtime_notice" }>,
  snapshots: readonly AgentSessionLiveSnapshot[],
  catalogDirectories: OpenCodeCatalogDirectories,
): AgentSessionLiveAdapterChange[] => {
  const scopes = new Map<string, RunnerWorkspaceRef>();
  for (const { ref } of snapshots)
    if (
      signal.type === "runtime_notice" ||
      !signal.workingDirectory ||
      ref.workingDirectory === signal.workingDirectory
    )
      scopes.set(runnerWorkspaceKey(ref), { runnerId: ref.runnerId, workspaceId: ref.workspaceId });
  if (signal.type === "catalog_invalidated")
    for (const [key, { scope, directories }] of catalogDirectories)
      if (!signal.workingDirectory || directories.has(signal.workingDirectory))
        scopes.set(key, scope);
  return [...scopes.values()].map(({ runnerId, workspaceId }): AgentSessionLiveAdapterChange => {
    if (signal.type === "runtime_notice")
      return {
        type: "runtime_notice",
        runnerId,
        workspaceId,
        runtimeKind: "opencode",
        message: signal.message,
      };
    const change = {
      type: "catalog_invalidated" as const,
      runnerId,
      workspaceId,
      runtimeKind: "opencode" as const,
    };
    return signal.workingDirectory
      ? { ...change, workingDirectory: signal.workingDirectory }
      : change;
  });
};

export const toContextUsage = (
  contextUsage: OpencodeSessionContextUsage,
): AgentSessionContextUsage => {
  const model = contextUsage.model;
  try {
    const input: z.input<typeof agentSessionContextUsageSchema> = {
      totalTokens: contextUsage.totalTokens,
    };
    if (model?.providerId) {
      input.providerId = model.providerId;
    }
    if (model?.modelId) {
      input.modelId = model.modelId;
    }
    if (model?.variant) {
      input.variant = model.variant;
    }
    if (model?.profileId) {
      input.profileId = model.profileId;
    }
    return agentSessionContextUsageSchema.parse(input);
  } catch (cause) {
    throw new HostValidationError({
      message: cause instanceof Error ? cause.message : String(cause),
      cause,
      details: { operation: "opencode-live-session.normalize-context" },
    });
  }
};

export const requireRuntime = (
  runtime: RuntimeInstanceSummary,
): Effect.Effect<
  OpenCodeRuntimeInstance,
  HostValidationError<OpenCodeRuntimeValidationDetails>
> => {
  if (isOpenCodeRuntimeInstance(runtime)) {
    return Effect.succeed(runtime);
  }
  if (runtime.kind !== "opencode") {
    return Effect.fail(
      new HostValidationError<OpenCodeRuntimeValidationDetails>({
        field: "runtime.kind",
        message: `OpenCode live-session adapter cannot prepare runtime kind '${runtime.kind}'.`,
        details: { runtimeId: runtime.runtimeId, runtimeKind: runtime.kind },
      }),
    );
  }
  if (runtime.runtimeRoute.type !== "local_http") {
    return Effect.fail(
      new HostValidationError<OpenCodeRuntimeValidationDetails>({
        field: "runtime.runtimeRoute",
        message: `OpenCode live-session adapter requires a local_http runtime route, received '${runtime.runtimeRoute.type}'.`,
        details: { runtimeId: runtime.runtimeId, runtimeRoute: runtime.runtimeRoute.type },
      }),
    );
  }
  return Effect.fail(
    new HostValidationError<OpenCodeRuntimeValidationDetails>({
      field: "runtime.runtimeProfileId",
      message: `OpenCode runtime '${runtime.runtimeId}' is missing its runtime profile ID.`,
      details: { runtimeId: runtime.runtimeId },
    }),
  );
};

/** Runs a state step and keeps its validation errors. Other throws become operation errors. */
export const stateEffect = <Value, Details extends object>(
  operation: string,
  run: () => Value,
  details: HostErrorDetails<Details>,
): Effect.Effect<Value, HostError> =>
  Effect.try({
    try: run,
    catch: (cause) =>
      cause instanceof HostValidationError
        ? cause
        : toHostOperationError(cause, operation, details),
  });
