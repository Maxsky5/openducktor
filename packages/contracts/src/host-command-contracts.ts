import { HOST_COMMAND_RESULT_SCHEMAS } from "./host-command-result-schemas";
import { z } from "zod";

/** The host commands. Each one has its result schema in `HOST_COMMAND_RESULT_SCHEMAS`. */
export type HostCommandName = keyof typeof HOST_COMMAND_RESULT_SCHEMAS;
// SAFETY: the keys of `HOST_COMMAND_RESULT_SCHEMAS` are exactly the host command names.
const commandNames = Object.keys(HOST_COMMAND_RESULT_SCHEMAS) as HostCommandName[];
export const HOST_COMMAND_NAMES: readonly HostCommandName[] = commandNames;

export const hostCommandInputRecordSchema = z.record(z.string(), z.unknown());
export type HostCommandInputRecord = z.output<typeof hostCommandInputRecordSchema>;
export type HostCommandArgs = HostCommandInputRecord | undefined;
