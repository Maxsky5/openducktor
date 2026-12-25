import { Effect, Scope } from "effect";
import { createUserEnvironment } from "../infrastructure/process/user-environment";
import type { UserEnvironmentResolution } from "../ports/user-environment-port";

/** A user environment that gives each resolution in turn, then repeats the last one. */
export const createTestUserEnvironment = (
  first: UserEnvironmentResolution,
  ...later: UserEnvironmentResolution[]
) => {
  let resolution = first;
  let resolveCalls = 0;
  const userEnvironment = createUserEnvironment(
    Effect.sync(() => {
      if (resolveCalls > 0) resolution = later.shift() ?? resolution;
      resolveCalls += 1;
      return resolution;
    }),
    Effect.runSync(Scope.make()),
  );
  return Object.assign(userEnvironment, { resolveCalls: () => resolveCalls });
};
