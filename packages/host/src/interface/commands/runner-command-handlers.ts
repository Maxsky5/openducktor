import type { RunnersListResult } from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostCommandArgs } from "./command-inputs";
import { requireNoArgs } from "./command-inputs";

/** The runners of this host. The embedded runner runs in the process of the host. */
export const createRunnerCommandHandlers = ({ runnerId }: { runnerId: string }) => ({
  runners_list: (args: HostCommandArgs) => {
    requireNoArgs("runners_list", args);
    return Effect.succeed<RunnersListResult>({ runners: [{ runnerId, embedded: true }] });
  },
});
