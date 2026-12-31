import { RUNTIME_DESCRIPTORS_BY_KIND, type RuntimeKind } from "@openducktor/contracts";
import type { AgentModelCatalog, AgentModelSelection } from "@openducktor/core";
import { agentModelInfoParts } from "@openducktor/frontend-core/lib/agent-model-presentation";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import { workspaceSessionRoleKindLabel } from "@openducktor/frontend-core/workspace-sessions/workspace-session-role-label";
import type { ResolvedTaskCard } from "@openducktor/workflows";
import type { SessionOwner } from "../session-target";

/** The title of the session header, its details, and what a screen reader hears. */
export type SessionHeaderText = {
  title: string;
  /** The role, the runtime, and the model. The menu shows them as its title. */
  details: string[];
  accessibilityLabel: string;
};

const ownerKindLabel = (owner: SessionOwner, readOnly: boolean): string => {
  if (owner.kind === "task") return "Task session";
  if (owner.kind === "chat") return "Session";
  return readOnly ? "Subagent session, read only" : "Session";
};

/** The role of the session, or the kind of session when it has no role. */
const roleLabel = (
  owner: SessionOwner,
  readOnly: boolean,
  task: ResolvedTaskCard | null,
): string | null => {
  if (owner.kind === "task") return task?.taskWorkflow.catalogRole(owner.role)?.label ?? null;
  if (owner.kind === "chat") return owner.record.roleSnapshot?.name ?? "Session";
  return readOnly ? "Read only" : null;
};

const roleAccessibilityLabel = (owner: SessionOwner, label: string | null): string | null => {
  if (owner.kind === "task") return label;
  const snapshot = owner.kind === "chat" ? owner.record.roleSnapshot : null;
  return snapshot ? `${workspaceSessionRoleKindLabel(snapshot)}: ${snapshot.name}` : null;
};

/** A chat shows its name, and a task session the task title once the task loads. */
const headerTitle = (
  owner: SessionOwner,
  readOnly: boolean,
  sessionTitle: string | null,
  taskTitle: string | null,
  startupTitle: string | null,
): string => {
  if (owner.kind === "chat") return workspaceSessionTitle(owner.record, startupTitle);
  if (owner.kind === "task" && taskTitle) return taskTitle;
  return sessionTitle ?? (readOnly ? "Subagent activity" : "Session");
};

export const sessionHeaderText = ({
  owner,
  readOnly,
  sessionTitle,
  taskTitle,
  startupTitle = null,
  task,
  runtimeKind,
  selectedModel,
  modelCatalog,
}: {
  owner: SessionOwner;
  readOnly: boolean;
  /** The title of the session, or null before it has one. */
  sessionTitle: string | null;
  /** The title of the task of a task session, or null while it loads. */
  taskTitle: string | null;
  /** The title of the start of a chat, until the host gives the chat its name. */
  startupTitle?: string | null;
  task: ResolvedTaskCard | null;
  runtimeKind: RuntimeKind;
  selectedModel: AgentModelSelection | null;
  modelCatalog: AgentModelCatalog | null;
}): SessionHeaderText => {
  const title = headerTitle(owner, readOnly, sessionTitle, taskTitle, startupTitle);
  const modelLabel = selectedModel
    ? agentModelInfoParts(selectedModel, modelCatalog).join(" · ") || null
    : null;
  const role = roleLabel(owner, readOnly, task);
  const runtime = RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label;
  const kind = ownerKindLabel(owner, readOnly);
  const details = [role, runtime, modelLabel].filter((part) => part !== null);
  const spoken = [
    title,
    title === kind ? null : kind,
    roleAccessibilityLabel(owner, role),
    runtime,
    modelLabel,
  ].filter((part) => part !== null);
  return { title, details, accessibilityLabel: spoken.join(", ") };
};
