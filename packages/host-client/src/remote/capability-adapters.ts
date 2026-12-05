import { z } from "zod";
import {
  AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS,
  defaultRuntimeProfileId,
  hostCommandInputRecordSchema,
  isJsonObject,
  knownRuntimeKindValues,
  runtimeKindSchema,
  setOrClearSchema,
  type HostCommandArgs,
  type JsonObject,
  type JsonValue,
} from "@openducktor/contracts";
import { remoteError } from "./transport";

const LOAD_HISTORY_COMMAND = AGENT_RUNTIME_QUERY_COMMAND_CONTRACTS.loadSessionHistory.command;

const SETTINGS_PROFILE_COMMANDS = new Set([
  "workspace_preview_settings_snapshot_runtime",
  "workspace_save_settings_snapshot",
]);
const EXECUTABLE_CHECK_COMMAND = "runtime_executables_check";
const USAGE_REPORT_READ_COMMAND = "usage_report_read";

const DEFAULT_PROFILE_IDS = new Set<string>(knownRuntimeKindValues);
const stringSchema = z.string();
const runtimeProfileIdPatchSchema = setOrClearSchema(z.string().min(1));

type AdaptedJsonValue = { readonly value: JsonValue; readonly changed: boolean };
type AdaptedJsonObject = { readonly value: JsonObject; readonly changed: boolean };

/** The history read input with `toolDetails: "on_demand"`. */
const withCompactHistory = (args: HostCommandArgs): HostCommandArgs => ({
  ...args,
  input: { ...hostCommandInputRecordSchema.parse(args?.input), toolDetails: "on_demand" },
});

const unsupportedNamedProfilesError = () =>
  remoteError(
    "capability_missing",
    "This host does not support named runtime profiles.",
    "Update the host or select a default runtime profile.",
  );

const assertDefaultProfileMatchesRecord = (profileId: string, record: JsonObject): void => {
  const siblingRuntimeKind = stringSchema.safeParse(record.runtimeKind);
  if (siblingRuntimeKind.success) {
    const parsedKind = runtimeKindSchema.safeParse(siblingRuntimeKind.data);
    if (parsedKind.success && profileId === defaultRuntimeProfileId(parsedKind.data)) {
      return;
    }
    if (DEFAULT_PROFILE_IDS.has(profileId)) {
      throw remoteError(
        "invalid_protocol",
        `Runtime profile "${profileId}" does not match runtime "${siblingRuntimeKind.data}".`,
        "Select a runtime profile for the chosen harness.",
      );
    }
    throw unsupportedNamedProfilesError();
  }
  if (!DEFAULT_PROFILE_IDS.has(profileId)) {
    throw unsupportedNamedProfilesError();
  }
};

const assertStrippableProfileEntry = (
  entry: JsonValue,
  record: JsonObject,
  allowSetOrClear: boolean,
): void => {
  if (entry === undefined || entry === null || entry === "") return;

  const stringEntry = stringSchema.safeParse(entry);
  if (stringEntry.success) {
    assertDefaultProfileMatchesRecord(stringEntry.data, record);
    return;
  }

  if (allowSetOrClear) {
    const patchEntry = runtimeProfileIdPatchSchema.safeParse(entry);
    if (patchEntry.success) {
      if (patchEntry.data.type === "clear") return;
      assertDefaultProfileMatchesRecord(patchEntry.data.value, record);
      return;
    }
  }

  throw unsupportedNamedProfilesError();
};

const stripProfileIdFromValue = (value: JsonValue, allowSetOrClear: boolean): AdaptedJsonValue => {
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const adapted = stripProfileIdFromValue(item, allowSetOrClear);
      if (adapted.changed) changed = true;
      return adapted.value;
    });
    return changed ? { value: next, changed: true } : { value, changed: false };
  }
  if (!isJsonObject(value)) return { value, changed: false };
  return stripProfileIdFromRecord(value, allowSetOrClear);
};

const stripProfileIdFromRecord = (
  record: JsonObject,
  allowSetOrClear: boolean,
): AdaptedJsonObject => {
  let changed = false;
  const next: Record<string, JsonValue> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (key === "runtimeProfileId") {
      assertStrippableProfileEntry(entry, record, allowSetOrClear);
      changed = true;
      continue;
    }
    const adapted = stripProfileIdFromValue(entry, allowSetOrClear);
    if (adapted.changed) changed = true;
    next[key] = adapted.value;
  }
  return changed ? { value: next, changed: true } : { value: record, changed: false };
};

const adaptLegacyRuntimeProfileArgs = (command: string, args: HostCommandArgs): HostCommandArgs => {
  if (!args) return args;
  // SAFETY: Remote host command arguments are JSON payloads serialized over the host channel.
  const payload = args as JsonValue;
  if (!isJsonObject(payload)) return args;
  const record = payload;
  const isSettingsCommand = SETTINGS_PROFILE_COMMANDS.has(command);
  if (isSettingsCommand) {
    const snapshot = isJsonObject(record.snapshot) ? record.snapshot : null;
    const global = snapshot && isJsonObject(snapshot.global) ? snapshot.global : null;
    if (global && global.runtimeProfiles !== undefined) {
      throw remoteError(
        "capability_missing",
        "This host does not support named runtime profiles.",
        "Update the host to manage runtime profiles.",
      );
    }
  }
  if (command === EXECUTABLE_CHECK_COMMAND && record.profiles !== undefined) {
    throw remoteError(
      "capability_missing",
      "This host does not support checking named runtime profiles.",
      "Update the host to check runtime profiles.",
    );
  }
  if (command === USAGE_REPORT_READ_COMMAND) {
    if (
      record.usageSourceId !== undefined &&
      record.usageSourceId !== null &&
      record.usageSourceId !== ""
    ) {
      throw remoteError(
        "capability_missing",
        "This host does not support filtering usage by runtime profile source.",
        "Update the host or view usage by harness.",
      );
    }
    if ("usageSourceId" in record) {
      const { usageSourceId: _usageSourceId, ...rest } = record;
      return rest;
    }
    return args;
  }
  const adapted = stripProfileIdFromRecord(record, isSettingsCommand);
  return adapted.changed ? adapted.value : args;
};

const DRAFT_SAVE_COMMAND = "workflow_draft_save";
const withoutDraftBaseline = (args: HostCommandArgs): HostCommandArgs => {
  const {
    expectedDraftUpdatedAtMs: _draftTime,
    expectedLatestVersion: _latestVersion,
    ...rest
  } = hostCommandInputRecordSchema.parse(args);
  return rest;
};

/** Adapts command arguments to the capabilities negotiated with the remote host. */
export const adaptRemoteCommandArgs = ({
  command,
  args,
  compactHistory,
  runtimeProfiles,
  workflowDesigner = true,
}: {
  command: string;
  args: HostCommandArgs;
  compactHistory: boolean;
  runtimeProfiles: boolean;
  workflowDesigner?: boolean;
}): HostCommandArgs => {
  const compacted =
    command === LOAD_HISTORY_COMMAND && compactHistory ? withCompactHistory(args) : args;
  const draftAdapted =
    command === DRAFT_SAVE_COMMAND && !workflowDesigner
      ? withoutDraftBaseline(compacted)
      : compacted;
  return runtimeProfiles ? draftAdapted : adaptLegacyRuntimeProfileArgs(command, draftAdapted);
};
