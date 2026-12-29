import type { RuntimeDescriptor, RuntimeKind } from "@openducktor/contracts";

export const resolveRuntimePromptInputSupport = ({
  runtimeDefinitions,
  runtimeKind,
}: {
  runtimeDefinitions: RuntimeDescriptor[];
  runtimeKind: RuntimeKind | null;
}) => {
  const promptInput = runtimeDefinitions.find((definition) => definition.kind === runtimeKind)
    ?.capabilities.promptInput;
  return {
    supportsAttachments: promptInput?.supportsAttachments ?? false,
    runtimeSupportsSlashCommands: promptInput?.supportsSlashCommands ?? false,
    supportsFileSearch: promptInput?.supportsFileSearch ?? false,
    supportsSkillReferences: promptInput?.supportsSkillReferences ?? false,
    supportsSubagentReferences: promptInput?.supportsSubagentReferences ?? false,
  };
};
