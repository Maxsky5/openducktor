import {
  type AgentModelCatalog,
  type AgentModelSelection,
  findCatalogModel,
  resolveSavedModelAlias,
} from "@openducktor/core";

const findModel = (
  catalog: AgentModelCatalog | null | undefined,
  providerId: string | undefined,
  modelId: string | undefined,
) =>
  catalog && providerId && modelId
    ? findCatalogModel(catalog, resolveSavedModelAlias(catalog, { providerId, modelId }))
    : null;

/** The name of a model: its catalog name, or its model ID when the catalog does not list it. */
export const agentModelName = (
  model: Pick<AgentModelSelection, "providerId" | "modelId">,
  catalog: AgentModelCatalog | null | undefined,
): string =>
  findModel(catalog, model.providerId, model.modelId)?.modelName?.trim() || model.modelId;

/** Model metadata shared by final chat messages and session previews. */
export const agentModelInfoParts = (
  model: Partial<Pick<AgentModelSelection, "profileId" | "providerId" | "modelId" | "variant">>,
  catalog?: AgentModelCatalog | null,
): string[] => {
  const parts: string[] = [];
  const profile = model.profileId?.trim();
  if (profile) parts.push(profile);
  const providerId = model.providerId?.trim();
  const modelId = model.modelId?.trim();
  const catalogModel = findModel(catalog, providerId, modelId);
  const providerModel = [providerId, catalogModel?.modelName?.trim() ?? modelId]
    .filter(Boolean)
    .join("/");
  if (providerModel) parts.push(providerModel);
  // A model that the catalog lists without effort levels shows no effort, also when the runtime
  // names one, such as `default`.
  const effort = model.variant?.trim();
  const hasEfforts = !catalogModel || catalogModel.variants.length > 0;
  if (effort && hasEfforts) parts.push(effort);
  return parts;
};
