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

/** What a screen reader hears for the role: a chat role says if it is built-in or custom. */
const roleAccessibilityLabel = (owner: SessionOwner, label: string): string => {
  const snapshot = owner.kind === "chat" ? owner.record.roleSnapshot : null;
  return snapshot ? `${workspaceSessionRoleKindLabel(snapshot)}: ${label}` : label;
};

/** A chat shows its name, and a task session the task title once the task loads. */
const headerTitle = (
  owner: SessionOwner,
  readOnly: boolean,
  sessionTitle: string | null,
  taskTitle: string | null,
): string => {
  if (owner.kind === "chat") return workspaceSessionTitle(owner.record);
  if (owner.kind === "task" && taskTitle) return taskTitle;
  return sessionTitle ?? (readOnly ? "Subagent activity" : "Session");
};

export const sessionHeaderText = ({
  owner,
  readOnly,
  sessionTitle,
  taskTitle,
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
  task: ResolvedTaskCard | null;
  runtimeKind: RuntimeKind;
  selectedModel: AgentModelSelection | null;
  modelCatalog: AgentModelCatalog | null;
}): SessionHeaderText => {
  const title = headerTitle(owner, readOnly, sessionTitle, taskTitle);
  const modelLabel = selectedModel
    ? agentModelInfoParts(selectedModel, modelCatalog).join(" · ") || null
    : null;
  const role = roleLabel(owner, readOnly, task);
  const runtime = RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label;
  const details = [role, runtime, modelLabel].filter((part) => part !== null);
  const spokenDetails = [
    role === null ? null : roleAccessibilityLabel(owner, role),
    runtime,
    modelLabel,
  ].filter((part) => part !== null);
  return {
    title,
    details,
    accessibilityLabel: [title, ownerKindLabel(owner, readOnly), ...spokenDetails].join(", "),
  };
};
