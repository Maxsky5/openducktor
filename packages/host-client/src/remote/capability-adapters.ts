import { z } from "zod";
import {
  AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS,
  hostCommandInputRecordSchema,
  isDefaultRuntimeProfileId,
  isJsonObject,
  isKnownDefaultRuntimeProfileId,
  runtimeKindSchema,
  type HostCommandArgs,
  type JsonObject,
  type JsonValue,
} from "@openducktor/contracts";
import { type RemoteConnectionError, remoteError } from "./transport";

const LOAD_HISTORY_COMMAND = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistory.command;

const FAVORITES_UPDATE_COMMAND = "workspace_update_agent_model_favorites";

const stringSchema = z.string();

/** The history read input with `toolDetails: "on_demand"`. */
const withCompactHistory = (args: HostCommandArgs): HostCommandArgs => ({
  ...args,
  input: { ...hostCommandInputRecordSchema.parse(args?.input), toolDetails: "on_demand" },
});

const unsupportedPerProfileFavoritesError = (): RemoteConnectionError =>
  remoteError(
    "capability_missing",
    "This host does not support per-profile favorite models.",
    "Update the host or save favorites on a default runtime profile.",
  );

const asJsonObjectArgs = (args: HostCommandArgs): JsonObject | null => {
  if (!args) return null;
  // SAFETY: Remote host command arguments are JSON payloads serialized over the host channel.
  const payload = args as JsonValue;
  return isJsonObject(payload) ? payload : null;
};

const assertDefaultProfileMatchesRecord = (profileId: string, record: JsonObject): void => {
  const siblingRuntimeKind = stringSchema.safeParse(record.runtimeKind);
  if (!siblingRuntimeKind.success) {
    if (!isKnownDefaultRuntimeProfileId(profileId)) {
      throw unsupportedPerProfileFavoritesError();
    }
    return;
  }
  const parsedKind = runtimeKindSchema.safeParse(siblingRuntimeKind.data);
  if (parsedKind.success && isDefaultRuntimeProfileId(parsedKind.data, profileId)) {
    return;
  }
  if (isKnownDefaultRuntimeProfileId(profileId)) {
    throw remoteError(
      "invalid_protocol",
      `Runtime profile "${profileId}" does not match runtime "${siblingRuntimeKind.data}".`,
      "Select a runtime profile for the chosen harness.",
    );
  }
  throw unsupportedPerProfileFavoritesError();
};

const adaptLegacyFavoriteProfileArgs = (args: HostCommandArgs): HostCommandArgs => {
  const record = asJsonObjectArgs(args);
  const change = record?.change;
  if (!isJsonObject(change) || !isJsonObject(change.target)) return args;
  const { runtimeProfileId, ...target } = change.target;
  if (runtimeProfileId === undefined) return args;
  const profile = stringSchema.safeParse(runtimeProfileId);
  if (!profile.success) throw unsupportedPerProfileFavoritesError();
  assertDefaultProfileMatchesRecord(profile.data, target);
  return { ...record, change: { ...change, target } };
};

/** Adapts command arguments to the capabilities negotiated with the remote host. */
export const adaptRemoteCommandArgs = ({
  command,
  args,
  modelFavoriteProfiles,
}: {
  command: string;
  args: HostCommandArgs;
  modelFavoriteProfiles: boolean;
}): HostCommandArgs => {
  if (command === LOAD_HISTORY_COMMAND) return withCompactHistory(args);
  if (command === FAVORITES_UPDATE_COMMAND && !modelFavoriteProfiles)
    return adaptLegacyFavoriteProfileArgs(args);
  return args;
};
