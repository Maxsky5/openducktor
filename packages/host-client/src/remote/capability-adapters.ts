import {
  AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS,
  hostCommandInputRecordSchema,
  type HostCommandArgs,
} from "@openducktor/contracts";

const LOAD_HISTORY_COMMAND = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistory.command;

/** The history read input with `toolDetails: "on_demand"`. */
const withCompactHistory = (args: HostCommandArgs): HostCommandArgs => ({
  ...args,
  input: { ...hostCommandInputRecordSchema.parse(args?.input), toolDetails: "on_demand" },
});

/** Remote history reads request compact tool results to stay within the response size limit. */
export const adaptRemoteCommandArgs = ({
  command,
  args,
}: {
  command: string;
  args: HostCommandArgs;
}): HostCommandArgs => {
  if (command === LOAD_HISTORY_COMMAND) return withCompactHistory(args);
  return args;
};
