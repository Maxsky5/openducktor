import { RUNTIME_DESCRIPTORS_BY_KIND, type RuntimeDescriptor } from "@openducktor/contracts";

export type RuntimeDefinitionsService = {
  listRuntimeDefinitions(): RuntimeDescriptor[];
};

export const createRuntimeDefinitionsService = (): RuntimeDefinitionsService => ({
  listRuntimeDefinitions: () => Object.values(RUNTIME_DESCRIPTORS_BY_KIND),
});
