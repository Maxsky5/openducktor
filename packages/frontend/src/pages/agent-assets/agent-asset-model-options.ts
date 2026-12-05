import type { RuntimeKind } from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import type { ComboboxOption } from "@/components/ui/combobox";

export type ModelOption = ComboboxOption & { efforts: readonly string[] };

const ANTIGRAVITY_TIERS: ModelOption[] = [
  { value: "flash", label: "Flash", efforts: [] },
  { value: "flash_lite", label: "Flash Lite", efforts: [] },
  { value: "pro", label: "Pro", efforts: [] },
];

export const modelOptions = (
  runtimeKind: RuntimeKind,
  catalog: AgentModelCatalog | null,
): ModelOption[] => {
  if (runtimeKind === "antigravity") return ANTIGRAVITY_TIERS;
  return (catalog?.models ?? []).map((model) =>
    runtimeKind === "opencode"
      ? {
          value: `${model.providerId}/${model.modelId}`,
          label: model.modelName,
          secondaryLabel: model.providerName,
          efforts: model.variants.filter((variant) => variant !== "default"),
        }
      : { value: model.modelId, label: model.modelName, efforts: model.variants },
  );
};
