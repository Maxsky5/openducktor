import {
  isDefaultRuntimeProfileId,
  knownRuntimeKindValues,
  type HostMcpBridgeStatus,
  type HostRuntimeFailurePhase,
  type HostRuntimeStatus,
  type RuntimeKind,
  type RuntimeProfileEntry,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { isHostRuntimeLifecycleBusy } from "../lib/host-runtime-status";
import {
  formatRuntimeProfileLabel,
  resolveKnownRuntimeProfiles,
  runtimeProfilesOfSnapshot,
} from "../lib/runtime-profile-labels";
import {
  buildObservedCheck,
  LOADING_STATUS,
  runtimeLabel,
  UNAVAILABLE_STATUS,
} from "./diagnostics-check-section";
import type {
  BuildDiagnosticsPanelModelInput,
  DiagnosticsCheckBase,
  DiagnosticsCheckModel,
  DiagnosticsHostModel,
  DiagnosticsRuntimeAction,
  DiagnosticsRuntimeEntryModel,
  DiagnosticsRuntimeFailureModel,
  DiagnosticsRuntimesModel,
  DiagnosticsStatus,
} from "./diagnostics-panel-model";

const PATH_TITLE = "PATH";
const GIT_TITLE = "Git";
const MCP_BRIDGE_TITLE = "OpenDucktor MCP bridge";

export type HostDiagnosticsState = { reasons: string[]; isLoading: boolean };

export const buildHostModel = (input: BuildDiagnosticsPanelModelInput): DiagnosticsHostModel => ({
  runtimes: buildRuntimesModel(input),
  tools: [buildPathCheck(input), buildGitCheck(input), buildMcpBridgeCheck(input)],
});

export const collectHostState = (
  input: BuildDiagnosticsPanelModelInput,
  host: DiagnosticsHostModel,
): HostDiagnosticsState => {
  const { runtimes } = host;
  const reasons: string[] = [];
  // Without a live connection, every read fails. These failures say nothing about the host.
  if (input.connectionLive && input.runtimeDefinitionsError) {
    reasons.push(input.runtimeDefinitionsError);
  }
  if (
    input.connectionLive &&
    (input.runtimeStatus.streamError !== null || input.runtimeStatus.readError !== null)
  ) {
    reasons.push(runtimes.notice ?? "Runtime status is not current.");
  }
  // The runtime row shows the full cause. The issue list stays short.
  const knownProfiles = listKnownProfileEntries(input);
  for (const profile of knownProfiles) {
    const status = resolveProfileStatus(profile, input);
    if (status?.state !== "error") continue;
    const summary = status.failure ? FAILURE_SUMMARIES[status.failure.phase] : "has an error";
    const label = formatRuntimeProfileLabel({
      runtimeKind: profile.runtimeKind,
      runtimeProfileId: profile.id,
      profiles: knownProfiles,
      descriptorLabel: runtimeLabel(input.runtimeDefinitions, profile.runtimeKind),
    }).label;
    reasons.push(`The ${label} runtime ${summary}.`);
  }
  const mcpBridge = input.runtimeStatus.snapshot?.mcpBridge ?? null;
  for (const check of host.tools) {
    if (check.key === "path" || check.key === "git") reasons.push(...check.errors);
  }
  if (mcpBridge?.state === "failed") {
    reasons.push(mcpBridge.failure ?? "The OpenDucktor MCP bridge did not start.");
  }
  const isLoading =
    input.connectionLive &&
    (input.isLoadingRuntimeDefinitions ||
      input.runtimeStatus.isLoading ||
      runtimes.entries.some((entry) => entry.status.health === "busy") ||
      host.tools.some((check) => check.status.health === "loading") ||
      mcpBridge?.state === "starting");
  return { reasons, isLoading };
};

/** No read of the runtime status runs without a live connection. */
const runtimeStatusLoading = (input: BuildDiagnosticsPanelModelInput): boolean =>
  input.connectionLive && input.runtimeStatus.isLoading;

const listKnownProfileEntries = (input: BuildDiagnosticsPanelModelInput): RuntimeProfileEntry[] => {
  const raw = input.runtimeStatus.profilesById
    ? Object.values(input.runtimeStatus.profilesById)
    : runtimeProfilesOfSnapshot(input.runtimeStatus.snapshot);
  const definitions = knownRuntimeKindValues.map((kind) => ({
    kind,
    label: runtimeLabel(input.runtimeDefinitions, kind),
  }));
  return resolveKnownRuntimeProfiles(raw, definitions);
};

const resolveProfileStatus = (
  profile: RuntimeProfileEntry,
  input: BuildDiagnosticsPanelModelInput,
): HostRuntimeStatus | undefined =>
  profile.status ??
  input.runtimeStatus.statusByProfileId?.[profile.id] ??
  (isDefaultRuntimeProfileId(profile.runtimeKind, profile.id)
    ? input.runtimeStatus.statusByKind[profile.runtimeKind]
    : undefined);

/** Without a live connection, the overview says once that the shown states can be out of date. */
const buildRuntimesModel = (input: BuildDiagnosticsPanelModelInput): DiagnosticsRuntimesModel => {
  const knownProfiles = listKnownProfileEntries(input);
  const entries = knownProfiles.map((profile) => {
    const label = formatRuntimeProfileLabel({
      runtimeKind: profile.runtimeKind,
      runtimeProfileId: profile.id,
      profiles: knownProfiles,
      descriptorLabel: runtimeLabel(input.runtimeDefinitions, profile.runtimeKind),
    }).label;
    return buildRuntimeEntry(
      profile.runtimeKind,
      profile.id,
      label,
      resolveProfileStatus(profile, input),
      input,
    );
  });
  return {
    notice: input.connectionLive ? buildRuntimeStatusNotice(input.runtimeStatus) : null,
    entries,
  };
};

const stripGitPrefix = (version: string): string => version.replace(/^git version\s+/i, "");

const buildPathCheck = (input: BuildDiagnosticsPanelModelInput): DiagnosticsCheckModel =>
  buildObservedCheck(
    { key: "path", title: PATH_TITLE, value: null, details: [] },
    input.pathCheck,
    input.connectionLive,
    (data) => ({
      status: data.ok ? { health: "ok", label: "Available" } : { health: "failed", label: "Issue" },
      errors: data.ok ? [] : [data.error ?? "The user PATH is unavailable."],
    }),
  );

const buildGitCheck = (input: BuildDiagnosticsPanelModelInput): DiagnosticsCheckModel => {
  const { data } = input.gitCheck;
  const base: DiagnosticsCheckBase = {
    key: "git",
    title: GIT_TITLE,
    value: data?.version ? stripGitPrefix(data.version) : null,
    details: data?.executablePath
      ? [{ label: "Executable", value: data.executablePath, isPath: true }]
      : [],
  };
  return buildObservedCheck(base, input.gitCheck, input.connectionLive, (result) => ({
    status: result.ok ? { health: "ok", label: "Available" } : { health: "failed", label: "Issue" },
    errors: result.ok ? [] : [result.error ?? "Git is unavailable."],
  }));
};

const MCP_BRIDGE_STATUSES = {
  starting: { health: "busy", label: "Starting" },
  ready: { health: "ok", label: "Ready" },
  failed: { health: "failed", label: "Error" },
} satisfies Record<HostMcpBridgeStatus["state"], DiagnosticsStatus>;

/** The host publishes each bridge state change, so this row follows the bridge without a check. */
const buildMcpBridgeCheck = (input: BuildDiagnosticsPanelModelInput): DiagnosticsCheckModel => {
  const bridge = input.runtimeStatus.snapshot?.mcpBridge ?? null;
  const base: DiagnosticsCheckBase = {
    key: "mcp-bridge",
    title: MCP_BRIDGE_TITLE,
    value: null,
    details: bridge?.hostUrl ? [{ label: "Address", value: bridge.hostUrl, isPath: true }] : [],
  };
  if (bridge === null) {
    const status = runtimeStatusLoading(input) ? LOADING_STATUS : UNAVAILABLE_STATUS;
    return { ...base, status, notice: null, errors: [] };
  }
  return {
    ...base,
    status: MCP_BRIDGE_STATUSES[bridge.state],
    notice: null,
    errors: bridge.failure === null ? [] : [bridge.failure],
  };
};

const FAILURE_SUMMARIES = {
  configuration: "could not read its settings",
  start: "could not start",
  run: "stopped unexpectedly",
  stop: "could not stop",
} satisfies Record<HostRuntimeFailurePhase, string>;

const HOST_RUNTIME_STATE_STATUSES = {
  disabled: { health: "neutral", label: "Disabled" },
  starting: { health: "busy", label: "Starting" },
  ready: { health: "ok", label: "Ready" },
  restarting: { health: "busy", label: "Restarting" },
  stopping: { health: "busy", label: "Stopping" },
  error: { health: "failed", label: "Error" },
} satisfies Record<HostRuntimeStatus["state"], DiagnosticsStatus>;

const PROGRESS_MESSAGES = {
  disabled: null,
  starting: "Starting the runtime…",
  ready: null,
  restarting: "Restarting the runtime…",
  stopping: "Stopping the runtime…",
  error: null,
} satisfies Record<HostRuntimeStatus["state"], string | null>;

const buildRuntimeEntry = (
  kind: RuntimeKind,
  runtimeProfileId: RuntimeProfileId,
  label: string,
  status: HostRuntimeStatus | undefined,
  input: BuildDiagnosticsPanelModelInput,
): DiagnosticsRuntimeEntryModel => {
  if (status === undefined) {
    return {
      kind,
      runtimeProfileId,
      label,
      status: runtimeStatusLoading(input) ? LOADING_STATUS : UNAVAILABLE_STATUS,
      version: null,
      executablePath: null,
      effectiveExecutablePath: null,
      progress: null,
      failure: null,
      action: null,
      isLifecycleBusy: false,
    };
  }
  return {
    kind,
    runtimeProfileId,
    label,
    status: HOST_RUNTIME_STATE_STATUSES[status.state],
    version: status.version,
    executablePath: status.configuredExecutablePath || null,
    effectiveExecutablePath:
      status.effectiveExecutablePath !== null &&
      status.effectiveExecutablePath !== status.configuredExecutablePath
        ? status.effectiveExecutablePath
        : null,
    progress: PROGRESS_MESSAGES[status.state],
    failure: buildRuntimeFailure(status),
    action: toRuntimeAction(status),
    isLifecycleBusy: isHostRuntimeLifecycleBusy(status.state),
  };
};

const buildRuntimeFailure = (status: HostRuntimeStatus): DiagnosticsRuntimeFailureModel | null =>
  status.state === "error" && status.failure !== null
    ? { message: status.failure.message, nextAction: status.failure.nextAction }
    : null;

const toRuntimeAction = (status: HostRuntimeStatus): DiagnosticsRuntimeAction => {
  if (status.enabled) {
    return { type: "restart", label: "Restart" };
  }
  // A saved disable whose old runtime did not stop. Retry applies the saved choice.
  if (status.state === "error") {
    return { type: "restart", label: "Retry apply" };
  }
  return { type: "open_settings" };
};

const buildRuntimeStatusNotice = (
  runtimeStatus: BuildDiagnosticsPanelModelInput["runtimeStatus"],
): string | null => {
  if (runtimeStatus.streamError !== null) {
    return `Live runtime updates stopped: ${runtimeStatus.streamError} These states can be out of date. Select Refresh to read them again.`;
  }
  if (runtimeStatus.readError !== null) {
    return `Runtime status could not be read: ${runtimeStatus.readError} These states can be out of date. Select Refresh to try again.`;
  }
  return null;
};
