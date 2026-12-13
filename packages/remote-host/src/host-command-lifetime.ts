import {
  type EffectHostCommandDispatch,
  type EffectNodeHostCommandRouter,
  HostOperationError,
} from "@openducktor/host";
import type { HostCommandInputRecord } from "@openducktor/contracts";
import { Deferred, Effect } from "effect";
/** Accepted network work belongs to the shell host, including while its listener is disabled. */
export type HostCommandLifetime = Pick<EffectNodeHostCommandRouter, "dispatch"> & {
  drain(): Effect.Effect<void>;
};
export const createHostCommandLifetime = (
  router: Pick<EffectNodeHostCommandRouter, "dispatch">,
): HostCommandLifetime => {
  let accepting = true;
  const commands = new Set<Deferred.Deferred<void>>();
  const dispatch: EffectHostCommandDispatch = (command: string, args?: HostCommandInputRecord) =>
    Effect.suspend(() => {
      if (!accepting)
        return Effect.fail(
          new HostOperationError({
            operation: "remote.invoke",
            message: "The host is shutting down. Reopen the shell to run work.",
          }),
        );
      const done = Deferred.makeUnsafe<void>();
      commands.add(done);
      return router
        .dispatch(command, args)
        .pipe(
          Effect.ensuring(
            Effect.sync(() => commands.delete(done)).pipe(
              Effect.andThen(Deferred.succeed(done, undefined)),
            ),
          ),
        );
    });
  return {
    dispatch,
    drain: (): Effect.Effect<void> =>
      Effect.suspend(() => {
        accepting = false;
        return Effect.all([...commands].map(Deferred.await), { discard: true });
      }),
  };
};
