import { Effect } from "effect";
import type { EffectHostCommandRouter } from "../interface/router/host-command-router";

/** Reads the ID of the embedded runner of a host router, for machine commands. */
export const embeddedRunnerId = async (
  router: Pick<EffectHostCommandRouter, "dispatch">,
): Promise<string> => {
  const { runners } = await Effect.runPromise(router.dispatch("runners_list"));
  const runner = runners.find(({ kind }) => kind === "embedded");
  if (!runner) throw new Error("The host has no embedded runner.");
  return runner.runnerId;
};
