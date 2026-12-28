import { type WorkflowRoleId as AgentRole } from "@openducktor/workflows";
import type { RuntimeKind } from "@openducktor/contracts";

const SETTINGS_REPO_AGENTS_LOCATION = "Settings > Repositories > Agents";

export const missingSessionDefaultModelError = (role: AgentRole): string =>
  `No model is configured for the ${role} session. Set a ${role} default or the repository Default Model in ${SETTINGS_REPO_AGENTS_LOCATION}.`;

export const unavailableSessionDefaultModelError = ({
  role,
  runtimeKind,
}: {
  role: AgentRole;
  runtimeKind: RuntimeKind;
}): string =>
  `The saved ${role} default or repository Default Model is not available for runtime ${runtimeKind}. Update it in ${SETTINGS_REPO_AGENTS_LOCATION}.`;

export const unavailableSessionDefaultCatalogError = ({
  role,
  runtimeKind,
  causeDetail,
}: {
  role: AgentRole;
  runtimeKind: RuntimeKind;
  causeDetail: string;
}): string => {
  const detail = causeDetail.trim();
  return `The saved ${role} default or repository Default Model for runtime ${runtimeKind} could not load.${detail ? ` ${detail}` : ""} Update the default in ${SETTINGS_REPO_AGENTS_LOCATION}.`;
};
