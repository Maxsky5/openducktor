import {
  agentSessionLiveEnvelopeScope,
  type BrowserHostEvent,
  type HostCommandInputRecord,
  type HostCommandResult,
  hostCommandInputRecordSchema,
  type HostEventEnvelope,
  isNoProjectWorkspace,
  type NotificationStreamFrame,
  type WorkspaceRecord,
  workspaceIdSchema,
} from "@openducktor/contracts";

// A client without `REMOTE_NO_PROJECT_CAPABILITY` cannot read a session folder, and it shows a
// repository setup for a workspace without a checkout. These functions remove No project and its
// sessions from the data of such a client, and find its commands for No project. They save nothing
// on the host.

const withoutNoProject = <Row extends { workspaceId: string }>(rows: readonly Row[]): Row[] =>
  rows.filter((row) => !isNoProjectWorkspace(row.workspaceId));

/**
 * The open workspaces without No project. The client shows no workspace without an active one, so
 * the first other workspace becomes active when the host selected No project.
 */
const openWorkspaces = (records: readonly WorkspaceRecord[]): WorkspaceRecord[] => {
  const visible = withoutNoProject(records);
  const hidden = records.find((row) => isNoProjectWorkspace(row.workspaceId));
  if (!hidden?.isActive) return visible;
  return visible.map((row, index) => (index === 0 ? { ...row, isActive: true } : row));
};

const catalog = (value: HostCommandResult<"workspace_catalog_get">) => ({
  ...value,
  openWorkspaces: openWorkspaces(value.openWorkspaces),
});

type ProjectedCommand =
  | "workspace_catalog_get"
  | "workspace_close"
  | "workspace_get_settings_snapshot"
  | "workspace_list"
  | "workspace_processes_list"
  | "workspace_remove"
  | "workspace_reopen"
  | "workspace_reorder"
  | "workspace_save_settings_snapshot";
type Projections = {
  [Command in ProjectedCommand]: (result: HostCommandResult<Command>) => HostCommandResult<Command>;
};

const RESULT_PROJECTIONS: Projections = {
  workspace_list: openWorkspaces,
  workspace_reorder: openWorkspaces,
  workspace_catalog_get: catalog,
  workspace_close: catalog,
  workspace_reopen: catalog,
  workspace_remove: (result) => ({ ...result, catalog: catalog(result.catalog) }),
  workspace_save_settings_snapshot: (result) =>
    result.type === "runtime_impact_changed"
      ? result
      : { ...result, workspaces: openWorkspaces(result.workspaces) },
  workspace_get_settings_snapshot: (result) => ({
    ...result,
    workspaces: Object.fromEntries(
      Object.entries(result.workspaces).filter(
        ([workspaceId]) => !isNoProjectWorkspace(workspaceId),
      ),
    ),
  }),
  workspace_processes_list: (result) => ({ ...result, groups: withoutNoProject(result.groups) }),
};

const namesNoProject = (value: HostCommandInputRecord[string]): boolean => {
  if (Array.isArray(value)) return value.some(namesNoProject);
  const nested = hostCommandInputRecordSchema.safeParse(value);
  return nested.success && isNoProjectInput(nested.data);
};

/** True when a `workspaceId` of a command input, at any depth, is No project. */
export const isNoProjectInput = (args: HostCommandInputRecord): boolean =>
  Object.entries(args).some(([name, value]) => {
    if (name !== "workspaceId") return namesNoProject(value);
    const workspaceId = workspaceIdSchema.safeParse(value);
    return workspaceId.success && isNoProjectWorkspace(workspaceId.data);
  });

/** True when the result of a command can contain No project. */
export const canContainNoProject = (command: string): command is ProjectedCommand =>
  Object.hasOwn(RESULT_PROJECTIONS, command);

/** The result of a command for a client that does not show No project. */
export const hideNoProject = <Command extends ProjectedCommand>(
  command: Command,
  result: HostCommandResult<Command>,
): HostCommandResult<Command> => RESULT_PROJECTIONS[command](result);

const browserEventWorkspaceId = (event: BrowserHostEvent): string | null => {
  switch (event.type) {
    case "tab_upserted":
      return event.tab.owner.workspaceId;
    case "tab_closed":
    case "notice":
      return event.owner.workspaceId;
    case "engine_changed":
    case "tabs_not_saved":
      return null;
  }
};

/** True when a host event belongs to No project or to one of its sessions. */
export const isNoProjectEvent = (envelope: HostEventEnvelope): boolean => {
  const workspaceId = eventWorkspaceId(envelope);
  return workspaceId !== null && isNoProjectWorkspace(workspaceId);
};

const eventWorkspaceId = (envelope: HostEventEnvelope): string | null => {
  switch (envelope.channel) {
    case "openducktor://agent-session-live-event":
      return agentSessionLiveEnvelopeScope(envelope.payload).workspaceId;
    case "openducktor://browser-event":
      return browserEventWorkspaceId(envelope.payload);
    case "openducktor://background-operation-progress":
      return envelope.payload.workspace.workspaceId;
    case "openducktor://session-startup-progress":
    case "openducktor://workspace-session-updated":
    case "openducktor://runner-transfers-updated":
      return envelope.payload.workspaceId;
    default:
      return null;
  }
};

/** True when a notification opens No project or one of its sessions. */
export const isNoProjectNotification = (frame: NotificationStreamFrame): boolean =>
  frame.type === "occurrence" && isNoProjectWorkspace(frame.selected.occurrence.workspaceId);
