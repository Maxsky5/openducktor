import type { RuntimeKind } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { RuntimeExecutableProbeLaunch } from "./runtime-executable-probe-port";

export type RuntimeHealth = {
  kind: RuntimeKind;
  ok: boolean;
  executablePath: string | null;
  version: string | null;
  error?: string | null | undefined;
};

export type RuntimeHealthPort = {
  /**
   * Reads the version of an executable with `--version` only. It starts no runtime and runs the
   * command without terminal color. Null when the executable reports no version.
   */
  readVersion(
    executablePath: string,
    options?: { readonly env?: NodeJS.ProcessEnv | undefined },
  ): Effect.Effect<string | null>;
  /**
   * Validates the executable and runs the protocol probe, which starts a short-lived runtime. A
   * failed validation or probe returns a result with `ok: false`, its error, and the read version.
   */
  getRuntimeHealth(
    kind: RuntimeKind,
    executablePath: string,
    launch?: RuntimeExecutableProbeLaunch,
  ): Effect.Effect<RuntimeHealth>;
};
