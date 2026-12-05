import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeKind,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import type {
  RuntimeDriver,
  RuntimeDrivers,
  RuntimeHandle,
  RuntimeStartContext,
} from "@openducktor/runtime-orchestration";
import { Effect } from "effect";
import type { HostError } from "../effect/host-errors";

export type TestRuntimeStart = (
  kind: RuntimeKind,
  context: RuntimeStartContext,
) => Effect.Effect<RuntimeHandle, HostError>;

/** A started test runtime. `events` records each start and stop in order. */
export const testRuntimeHandle = (
  kind: RuntimeKind,
  runtimeId: string,
  events: string[] = [],
): RuntimeHandle => ({
  runtime: {
    kind,
    runtimeId,
    runtimeRoute: { type: "host_service", identity: runtimeId },
    startedAt: "2026-10-03T10:00:00.000Z",
    descriptor: RUNTIME_DESCRIPTORS_BY_KIND[kind],
  },
  configuredExecutablePath: kind,
  effectiveExecutablePath: `/bin/${kind}`,
  stop: () => Effect.sync(() => void events.push(`stop:${runtimeId}`)),
});

/** Test drivers that start through `start` and accept every executable. */
export const createTestRuntimeDrivers = (
  start: TestRuntimeStart,
  overrides: Partial<Omit<RuntimeDriver<HostError>, "descriptor" | "start">> = {},
): RuntimeDrivers<HostError> => {
  const driverFor = (kind: RuntimeKind): RuntimeDriver<HostError> => ({
    descriptor: RUNTIME_DESCRIPTORS_BY_KIND[kind],
    start: (context) => start(kind, context),
    probeVersion: () => Effect.succeed(null),
    validateExecutable: () => Effect.void,
    stopSession: () => Effect.void,
    probeSession: () => Effect.succeed({ supported: true, hasLiveSession: false }),
    ...overrides,
  });
  return {
    opencode: driverFor("opencode"),
    codex: driverFor("codex"),
    claude: driverFor("claude"),
    antigravity: driverFor("antigravity"),
  };
};

/** Saved runtime profiles with every default profile disabled, except the given ones. */
export const testRuntimeProfiles = (
  enabled: Partial<Record<RuntimeKind, string>> = {},
): RuntimeProfileSettings[] =>
  (["opencode", "codex", "claude", "antigravity"] as const).map((kind) => ({
    id: kind,
    runtimeKind: kind,
    name: RUNTIME_DESCRIPTORS_BY_KIND[kind].label,
    enabled: kind in enabled,
    executablePath: enabled[kind] ?? "",
    loginFolder: null,
    arguments: [],
    environment: [],
  }));
