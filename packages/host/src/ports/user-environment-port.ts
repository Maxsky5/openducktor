import type { Effect } from "effect";

export type UserPathErrorReason =
  | "invalid_output"
  | "output_limit"
  | "shell_unavailable"
  | "spawn_failed"
  | "timed_out"
  | "unexpected_exit";

/** Why the host could not read the user PATH from the login shell. */
export type UserPathError = {
  message: string;
  reason: UserPathErrorReason;
  shell: string;
};

/** One resolution of the environment for child processes. */
export type UserEnvironmentResolution = {
  environment: NodeJS.ProcessEnv;
  /** The PATH error, or null when the environment has the user PATH. */
  error: UserPathError | null;
};

/** The latest resolution. Each completed resolution has a new revision. */
export type UserEnvironmentState = UserEnvironmentResolution & {
  revision: number;
};

/**
 * Reads the environment of child processes. The host starts before its login shell probe ends, so
 * this read waits for the probe. A process can therefore never start without the user PATH. Read it
 * for each process start, so a refresh reaches every later start.
 */
export type ReadEnvironment = Effect.Effect<NodeJS.ProcessEnv>;

/** Owns the environment that the host gives to child processes. */
export type UserEnvironmentPort = {
  /** The latest resolution. It waits until the first resolution ends. */
  current: Effect.Effect<UserEnvironmentState>;
  /** True until the first resolution ends. */
  isPending(): boolean;
  /** Resolves the environment again. Concurrent calls share one resolution. */
  refresh(): Effect.Effect<void>;
};
