import { type WorkflowRoleId as AgentRole } from "@openducktor/workflows";
import {
  resolveRuntimeProfileId,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import {
  type AgentModelCatalog,
  type AgentModelSelection,
  disabledSelectionMessage,
  sessionModelDescriptor,
} from "@openducktor/core";
import {
  formatRuntimeProfileLabel,
  type RuntimeProfileDescriptorLike,
} from "./runtime-profile-labels";

// The default can come from the repository, its runner, or all runners.
export const MODEL_DEFAULTS_LOCATION = "Settings > Models or Settings > Repositories > Agents";

export const missingSessionDefaultModelError = (role: AgentRole): string =>
  `No default model applies to the ${role} session. Set a ${role} model or a default model in ${MODEL_DEFAULTS_LOCATION}.`;

export const unavailableSessionDefaultModelError = ({
  role,
  runtimeKind,
}: {
  role: AgentRole;
  runtimeKind: RuntimeKind;
}): string =>
  `The default model of the ${role} session is not available for runtime ${runtimeKind}. Update it in ${MODEL_DEFAULTS_LOCATION}.`;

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
  return `The default model of the ${role} session for runtime ${runtimeKind} could not load.${detail ? ` ${detail}` : ""} Update the default in ${MODEL_DEFAULTS_LOCATION}.`;
};

type RuntimeProfileTarget = {
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
  profiles: readonly RuntimeProfileDescriptorLike[];
};

const profileLabel = ({ runtimeKind, ...profile }: RuntimeProfileTarget): string =>
  formatRuntimeProfileLabel({
    ...profile,
    runtimeKind,
    descriptorLabel: RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label,
  }).label;

/** Why a start form cannot use the saved model of a fresh session, or null. */
export const modelUnavailableReason = (
  catalog: AgentModelCatalog | null,
  choice: AgentModelSelection | null,
  profiles: readonly RuntimeProfileDescriptorLike[],
): string | null => {
  const disabled = disabledSelectionMessage(catalog, choice);
  if (disabled) return disabled;
  if (!catalog || !choice?.runtimeKind || sessionModelDescriptor(catalog, choice)) return null;
  const { runtimeKind, runtimeProfileId, providerId, modelId } = choice;
  const label = profileLabel({ runtimeKind, runtimeProfileId, profiles });
  return `“${modelId}” from “${providerId}” is not available in ${label} on this runner. Choose another model, or update the default in ${MODEL_DEFAULTS_LOCATION}.`;
};

/** The saved model uses a runtime profile that the runner does not have or that is off. */
export const runtimeProfileUnavailableReason = (target: RuntimeProfileTarget): string =>
  `The saved model uses ${profileLabel(target)}, which is not available on this runner. Choose another model, or update the default in ${MODEL_DEFAULTS_LOCATION}.`;

/** Why a runner that reported `profiles` cannot use the profile of the saved model, or null. */
export const missingRuntimeProfileReason = (
  choice: AgentModelSelection | null,
  profiles: readonly RuntimeProfileDescriptorLike[],
): string | null => {
  if (!choice?.runtimeKind || !profiles.length) return null;
  const { runtimeKind, runtimeProfileId } = choice;
  const profileId = resolveRuntimeProfileId(runtimeKind, runtimeProfileId);
  if (profiles.some(({ id }) => id === profileId)) return null;
  return runtimeProfileUnavailableReason({ runtimeKind, runtimeProfileId, profiles });
};
