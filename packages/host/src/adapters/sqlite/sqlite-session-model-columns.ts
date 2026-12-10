import {
  type AgentSessionRecord,
  type SessionMcpServerOverrides,
  sessionMcpServerOverridesSchema,
} from "@openducktor/contracts";

export const selectedModelColumns = (model: AgentSessionRecord["selectedModel"]) => ({
  modelRuntimeKind: model?.runtimeKind ?? null,
  modelProviderId: model?.providerId ?? null,
  modelId: model?.modelId ?? null,
  modelVariant: model?.variant ?? null,
  modelProfileId: model?.profileId ?? null,
  modelSpeed: model?.speed ?? null,
});

export const normalizeSessionMcpServerOverrides = (
  overrides: SessionMcpServerOverrides | undefined,
): SessionMcpServerOverrides | undefined =>
  overrides && Object.keys(overrides).length > 0 ? overrides : undefined;

export const serializeSessionMcpServerOverrides = (
  overrides: SessionMcpServerOverrides | undefined,
): string | null => {
  const normalized = normalizeSessionMcpServerOverrides(overrides);
  return normalized ? JSON.stringify(normalized) : null;
};

export const parseSessionMcpServerOverrides = (
  raw: string | null,
): SessionMcpServerOverrides | undefined => {
  if (raw === null) return undefined;
  const parsed = sessionMcpServerOverridesSchema.parse(JSON.parse(raw));
  return normalizeSessionMcpServerOverrides(parsed);
};
