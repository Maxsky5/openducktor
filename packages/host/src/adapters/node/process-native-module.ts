import {
  loadProcessNative,
  processNativeFileName,
  type ProcessNativeModule,
} from "@openducktor/process-native";
import { Effect } from "effect";
import {
  HostDependencyError,
  type HostDependencyErrorAggregate,
  type HostOperationErrorAggregate,
  toHostOperationError,
} from "../../effect/host-errors";

export type ProcessNativeLoader = Effect.Effect<ProcessNativeModule, HostDependencyErrorAggregate>;

/**
 * Loads the native module on first use, so a missing module fails the features that use
 * it with an actionable error instead of the host start.
 */
export const createProcessNativeLoader = (moduleDirectory: string): ProcessNativeLoader => {
  let native: ProcessNativeModule | null = null;
  return Effect.try({
    try: () => {
      native ??= loadProcessNative(moduleDirectory);
      return native;
    },
    catch: (cause) =>
      new HostDependencyError({
        dependency: "process-native",
        operation: "processNative.load",
        message: `OpenDucktor cannot load ${processNativeFileName()} from ${moduleDirectory}. Reinstall OpenDucktor, or run \`bun run build\` in a workspace checkout.`,
        cause,
      }),
  });
};

/** Calls one function of the native module. */
export const callNative = <Result>(
  load: ProcessNativeLoader,
  operation: string,
  run: (module: ProcessNativeModule) => Promise<Result>,
): Effect.Effect<Result, HostDependencyErrorAggregate | HostOperationErrorAggregate> =>
  load.pipe(
    Effect.flatMap((module) =>
      Effect.tryPromise({
        try: () => run(module),
        catch: (cause) => toHostOperationError(cause, operation),
      }),
    ),
  );
