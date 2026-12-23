import {
  type HostRuntimeStatus,
  isDefaultRuntimeProfileId,
  resolveRuntimeProfileId,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { describeHostRuntimeUnavailable } from "./host-runtime-status";
import { formatHarnessAndProfileName } from "./runtime-profile-labels";
import type { HostRuntimeStatusContextValue } from "../types/session-slices";

export type RuntimeReadinessState = "ready" | "checking" | "blocked";

export type RuntimeReadinessSnapshot = {
  state: RuntimeReadinessState;
  message: string | null;
};

export type RuntimeReadinessTarget =
  | { kind: "all" }
  | { kind: "runtime"; runtimeKind: RuntimeKind; runtimeProfileId?: RuntimeProfileId | undefined }
  | { kind: "resolving" }
  | { kind: "inactive" };

export const allRuntimeReadinessTarget = {
  kind: "all",
} satisfies RuntimeReadinessTarget;

export const resolvingRuntimeReadinessTarget = {
  kind: "resolving",
} satisfies RuntimeReadinessTarget;

export const inactiveRuntimeReadinessTarget = {
  kind: "inactive",
} satisfies RuntimeReadinessTarget;

export const runtimeReadinessTargetForRuntime = (
  runtimeKind: RuntimeKind | null | undefined,
  runtimeProfileId?: RuntimeProfileId | null | undefined,
): RuntimeReadinessTarget => {
  if (!runtimeKind) {
    return allRuntimeReadinessTarget;
  }

  return runtimeProfileId
    ? { kind: "runtime", runtimeKind, runtimeProfileId }
    : { kind: "runtime", runtimeKind };
};

export type RuntimeStatusReadinessInput = Pick<
  HostRuntimeStatusContextValue,
  "statusByKind" | "statusByProfileId" | "profilesById" | "isCurrent" | "readError" | "streamError"
>;

/**
 * The host status of a runtime profile, or undefined when the host reports none. The status of the
 * kind belongs to its default profile, so a named profile never takes it.
 */
export const readRuntimeProfileStatus = (
  {
    statusByKind,
    statusByProfileId,
  }: Pick<RuntimeStatusReadinessInput, "statusByKind" | "statusByProfileId">,
  runtimeKind: RuntimeKind,
  runtimeProfileId: RuntimeProfileId | null | undefined,
): HostRuntimeStatus | undefined => {
  const profileId = resolveRuntimeProfileId(runtimeKind, runtimeProfileId);
  return (
    statusByProfileId?.[profileId] ??
    (isDefaultRuntimeProfileId(runtimeKind, profileId) ? statusByKind[runtimeKind] : undefined)
  );
};

type DeriveRuntimeReadinessArgs = {
  hasWorkspace: boolean;
  runtimeDefinitions: RuntimeDescriptor[];
  isLoadingRuntimeDefinitions: boolean;
  runtimeDefinitionsError: string | null;
  runtimeStatus: RuntimeStatusReadinessInput;
  runtimeTarget?: RuntimeReadinessTarget;
};

/** For the `all` target, one ready runtime profile is enough. */
export const deriveRuntimeReadiness = ({
  hasWorkspace,
  runtimeDefinitions,
  isLoadingRuntimeDefinitions,
  runtimeDefinitionsError,
  runtimeStatus,
  runtimeTarget = allRuntimeReadinessTarget,
}: DeriveRuntimeReadinessArgs): RuntimeReadinessSnapshot => {
  if (!hasWorkspace) {
    return { state: "blocked", message: "Select a repository to use agent sessions." };
  }
  if (runtimeTarget.kind === "inactive") {
    return { state: "ready", message: null };
  }
  if (runtimeDefinitionsError) {
    return { state: "blocked", message: runtimeDefinitionsError };
  }
  if (isLoadingRuntimeDefinitions) {
    return { state: "checking", message: "Loading runtime definitions..." };
  }
  if (runtimeTarget.kind === "resolving") {
    return { state: "checking", message: "Resolving selected agent runtime..." };
  }

  if (runtimeTarget.kind === "runtime") {
    const definition = runtimeDefinitions.find(({ kind }) => kind === runtimeTarget.runtimeKind);
    if (!definition) {
      return {
        state: "blocked",
        message: `Runtime '${runtimeTarget.runtimeKind}' is not available for agent sessions.`,
      };
    }
    return readRuntimeProfileReadiness(runtimeStatus, definition, runtimeTarget.runtimeProfileId);
  }

  const allProfiles = runtimeStatus.profilesById
    ? Object.values(runtimeStatus.profilesById).filter((profile) => !profile.removed)
    : [];
  const entries =
    allProfiles.length > 0
      ? allProfiles.flatMap((profile) => {
          const definition = runtimeDefinitions.find(({ kind }) => kind === profile.runtimeKind);
          return definition
            ? [readRuntimeProfileReadiness(runtimeStatus, definition, profile.id)]
            : [];
        })
      : runtimeDefinitions.map((definition) => readRuntimeKindReadiness(runtimeStatus, definition));
  // A profile that is still checking can become ready, so it wins over a blocked profile.
  return (
    entries.find((entry) => entry.state === "ready") ??
    entries.find((entry) => entry.state === "checking") ??
    entries.find((entry) => entry.state === "blocked") ?? {
      state: "blocked",
      message: "No agent runtimes are available.",
    }
  );
};

/**
 * Readiness of one exact runtime profile. Only a current `ready` host status allows session
 * actions and runtime reads.
 */
export const readRuntimeProfileReadiness = (
  runtimeStatus: RuntimeStatusReadinessInput,
  runtime: Pick<RuntimeDescriptor, "kind" | "label">,
  runtimeProfileId?: RuntimeProfileId | null | undefined,
): RuntimeReadinessSnapshot => {
  if (runtimeStatus.streamError !== null) {
    return {
      state: "blocked",
      message: `Runtime status is not current because live updates stopped: ${runtimeStatus.streamError} Select Recheck to read it again.`,
    };
  }
  if (runtimeStatus.readError !== null) {
    return {
      state: "blocked",
      message: `Runtime status could not be read: ${runtimeStatus.readError} Select Recheck to read it again.`,
    };
  }
  const profileId = resolveRuntimeProfileId(runtime.kind, runtimeProfileId);
  const profileEntry = runtimeStatus.profilesById?.[profileId];
  const displayLabel = formatHarnessAndProfileName(runtime.label, profileEntry?.name);
  if (profileEntry?.removed) {
    return {
      state: "blocked",
      message: `${displayLabel} was removed. Choose another runtime profile in Settings or start a new session.`,
    };
  }
  const status =
    profileEntry?.status ?? readRuntimeProfileStatus(runtimeStatus, runtime.kind, profileId);
  if (status === undefined || !runtimeStatus.isCurrent) {
    return { state: "checking", message: "Loading runtime status..." };
  }
  switch (status.state) {
    case "ready":
      return { state: "ready", message: null };
    case "starting":
    case "restarting":
    case "stopping":
      return {
        state: "checking",
        message: describeHostRuntimeUnavailable(displayLabel, status.state, status.failure),
      };
    case "disabled":
    case "error":
      return {
        state: "blocked",
        message: describeHostRuntimeUnavailable(displayLabel, status.state, status.failure),
      };
  }
};

/**
 * Readiness of one exact kind (its default profile). Only a current `ready` host status allows
 * session actions and runtime reads. The label names the runtime in the message.
 */
export const readRuntimeKindReadiness = (
  runtimeStatus: RuntimeStatusReadinessInput,
  runtime: Pick<RuntimeDescriptor, "kind" | "label">,
): RuntimeReadinessSnapshot => readRuntimeProfileReadiness(runtimeStatus, runtime);
