import {
  type RuntimeSupportedScope,
  type AgentRuntimes,
  type AgentSessionStartMode,
  formatRuntimeDescriptorSchemaIssue,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeProfileSettings,
  runtimeDescriptorSchema,
} from "@openducktor/contracts";

export const getAvailableRuntimeDefinitions = ({
  runtimeDefinitions,
  agentRuntimes,
  runtimeProfiles,
}: {
  runtimeDefinitions: RuntimeDescriptor[];
  agentRuntimes: AgentRuntimes;
  runtimeProfiles?: readonly Pick<RuntimeProfileSettings, "runtimeKind" | "enabled">[] | undefined;
}): RuntimeDescriptor[] => {
  if (runtimeProfiles && runtimeProfiles.length > 0) {
    const enabledKinds = new Set(
      runtimeProfiles.filter((profile) => profile.enabled).map((profile) => profile.runtimeKind),
    );
    return runtimeDefinitions.filter((definition) => enabledKinds.has(definition.kind));
  }
  return runtimeDefinitions.filter(({ kind }) => agentRuntimes[kind].enabled);
};

export const findRuntimeDefinition = (
  runtimeDefinitions: readonly RuntimeDescriptor[],
  runtimeKind: RuntimeKind,
): RuntimeDescriptor | null => {
  return runtimeDefinitions.find((definition) => definition.kind === runtimeKind) ?? null;
};

export const resolveRuntimeKindSelection = ({
  runtimeDefinitions,
  requestedRuntimeKind,
}: {
  runtimeDefinitions: RuntimeDescriptor[];
  requestedRuntimeKind?: RuntimeKind | null;
}): RuntimeKind | null =>
  requestedRuntimeKind
    ? (findRuntimeDefinition(runtimeDefinitions, requestedRuntimeKind)?.kind ?? null)
    : null;

export const runtimeLabelFor = ({
  runtimeDefinitions,
  runtimeKind,
}: {
  runtimeDefinitions: RuntimeDescriptor[];
  runtimeKind: RuntimeKind;
}): string => {
  return findRuntimeDefinition(runtimeDefinitions, runtimeKind)?.label ?? runtimeKind;
};

export const runtimeSupportsStartMode = (
  runtimeDescriptor: RuntimeDescriptor,
  startMode: AgentSessionStartMode,
): boolean => {
  return runtimeDescriptor.capabilities.sessionLifecycle.supportedStartModes.includes(startMode);
};

export const filterRuntimeDefinitionsForStartMode = (
  runtimeDefinitions: RuntimeDescriptor[],
  startMode: AgentSessionStartMode,
): RuntimeDescriptor[] => {
  return runtimeDefinitions.filter((definition) => runtimeSupportsStartMode(definition, startMode));
};

type RuntimeScopedRole = { readonly runtimeScopes: readonly RuntimeSupportedScope[] };

/**
 * The workflow compatibility of a runtime. Role scopes and launch start modes are checked when a
 * session starts, against the workflow of its task.
 */
export const validateRuntimeDefinitionForOpenDucktor = (
  runtimeDescriptor: RuntimeDescriptor,
): string[] => {
  const descriptorParseResult = runtimeDescriptorSchema.safeParse(runtimeDescriptor);
  if (!descriptorParseResult.success) {
    // Intentionally stop after schema validation: capability policy checks assume a parsed
    // descriptor shape and can mask the root structural error on stale/malformed payloads.
    return descriptorParseResult.error.issues.map(formatRuntimeDescriptorSchemaIssue);
  }

  return descriptorParseResult.data.capabilities.workflow.supportsOdtWorkflowTools
    ? []
    : ["missing OpenDucktor workflow tool support"];
};

export const validateRuntimeDefinitionsForOpenDucktor = (
  runtimeDefinitions: RuntimeDescriptor[],
): string[] => {
  return runtimeDefinitions.flatMap((runtimeDescriptor) => {
    const errors = validateRuntimeDefinitionForOpenDucktor(runtimeDescriptor);
    if (errors.length === 0) {
      return [];
    }

    return [
      `Runtime '${runtimeDescriptor.kind}' is incompatible with OpenDucktor: ${errors.join("; ")}`,
    ];
  });
};

export const runtimeSupportsRole = (
  runtimeDescriptor: RuntimeDescriptor,
  role: RuntimeScopedRole,
): boolean => {
  const supportedScopes = new Set(runtimeDescriptor.capabilities.workflow.supportedScopes);
  return role.runtimeScopes.every((scope) => supportedScopes.has(scope));
};

export const filterRuntimeDefinitionsForRole = (
  runtimeDefinitions: RuntimeDescriptor[],
  role: RuntimeScopedRole,
): RuntimeDescriptor[] => {
  return runtimeDefinitions.filter((definition) => runtimeSupportsRole(definition, role));
};

export const filterRuntimeDefinitionsForDefaultSelection = (
  runtimeDefinitions: RuntimeDescriptor[],
  roles: readonly RuntimeScopedRole[] = [],
): RuntimeDescriptor[] =>
  runtimeDefinitions.filter((runtime) => roles.every((role) => runtimeSupportsRole(runtime, role)));
