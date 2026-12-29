import { Effect } from "effect";
import type { HostRuntimeService } from "../application/runtimes/host-runtime-service";

const unexpectedCall = (method: string) => () =>
  Effect.die(new Error(`Unexpected host runtime service call: ${method}`));

export const createHostRuntimeServiceTestDouble = (
  overrides: Partial<HostRuntimeService> = {},
): HostRuntimeService => ({
  initialize: unexpectedCall("initialize"),
  awaitStartup: unexpectedCall("awaitStartup"),
  snapshot: unexpectedCall("snapshot"),
  requireRuntime: unexpectedCall("requireRuntime"),
  restartImpact: unexpectedCall("restartImpact"),
  restart: unexpectedCall("restart"),
  previewSettings: unexpectedCall("previewSettings"),
  saveSettings: unexpectedCall("saveSettings"),
  latestProfileCommitSeq: () => {
    throw new Error("Unexpected host runtime service call: latestProfileCommitSeq");
  },
  ...overrides,
});
