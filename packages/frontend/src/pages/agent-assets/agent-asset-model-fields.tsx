import type {
  AgentAssetModelChoice,
  AgentAssetNativeField,
  RuntimeKind,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { useRuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useRuntimeModelCatalogs } from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import { type ReactElement, useId, useMemo } from "react";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { SESSION_MODEL } from "./agent-asset-form-model";
import { FieldIssues, type SectionProps } from "./agent-asset-form-sections";
import { runtimeLabel } from "./agent-asset-labels";
import { CodeText } from "./agent-asset-code-text";
import { OptionGroup, OptionRowFrame } from "./agent-asset-option-rows";
import { useAgentAssetScope } from "./agent-asset-scope";

type ModelOption = ComboboxOption & { efforts: readonly string[] };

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

const SESSION_OPTION = { value: "", label: "Same as the main session" };

const EFFORT_LABELS = new Map([
  ["none", "None"],
  ["minimal", "Minimal"],
  ["low", "Low"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "Extra high"],
  ["max", "Max"],
  ["ultra", "Ultra"],
]);
const effortLabel = (effort: string) => EFFORT_LABELS.get(effort) ?? effort;
const DEFAULT_EFFORT = { value: "", label: "Default" };

const effortsFor = (
  runtimeKind: RuntimeKind,
  options: readonly ModelOption[],
  model: string | null,
): string[] => {
  if (model) return [...(options.find((option) => option.value === model)?.efforts ?? [])];
  // OpenCode puts the variant in the model, so it needs a model first.
  if (runtimeKind === "opencode" || runtimeKind === "antigravity") return [];
  return [...new Set(options.flatMap((option) => option.efforts))];
};

const withCurrent = (options: ComboboxOption[], value: string | null): ComboboxOption[] =>
  value && !options.some((option) => option.value === value)
    ? [...options, { value, label: value }]
    : options;

/** The native keys of the model and of the effort. OpenCode writes the effort into `model`. */
const modelKeysOf = (fields: readonly AgentAssetNativeField[], runtimeKind: RuntimeKind) => {
  const keys = fields
    .filter((field) => field.setBy === "model" && !field.deprecated && !field.key.includes("."))
    .map((field) => field.key);
  const model = keys.find((key) => key === "model") ?? keys[0];
  return { model, effort: runtimeKind === "opencode" ? model : keys.find((key) => key !== model) };
};

const effortPlaceholder = (runtimeKind: RuntimeKind, model: string | null, noEffort: boolean) => {
  if (runtimeKind === "opencode" && model === null) return "Pick a model first";
  return noEffort ? "No effort setting" : DEFAULT_EFFORT.label;
};

/** The model and the reasoning effort that one runtime runs the subagent with. */
export function RuntimeModelFields({
  form,
  runtimeKind,
  catalog,
  isLoading,
}: SectionProps & {
  runtimeKind: RuntimeKind;
  catalog: AgentModelCatalog | null;
  isLoading: boolean;
}): ReactElement {
  const labelId = useId();
  const effortId = useId();
  const { workspace } = useAgentAssetScope();
  const choice = form.state.models[runtimeKind] ?? SESSION_MODEL;
  const options = useMemo(() => modelOptions(runtimeKind, catalog), [runtimeKind, catalog]);
  const efforts = useMemo(
    () => effortsFor(runtimeKind, options, choice.model),
    [runtimeKind, options, choice.model],
  );
  const modelChoices = useMemo(
    () => withCurrent([SESSION_OPTION, ...options], choice.model),
    [options, choice.model],
  );
  const effortChoices = useMemo(
    () =>
      withCurrent(
        [
          DEFAULT_EFFORT,
          ...efforts.map((effort) => ({ value: effort, label: effortLabel(effort) })),
        ],
        choice.effort,
      ),
    [efforts, choice.effort],
  );
  const setChoice = (next: AgentAssetModelChoice) => form.actions.setModel(runtimeKind, next);
  const label = runtimeLabel(runtimeKind);
  const issues = form.meta
    .issuesFor("model")
    .filter((issue) => issue.runtimeKind === null || issue.runtimeKind === runtimeKind);
  const noEffort = efforts.length === 0 && choice.effort === null;
  const keys = modelKeysOf(form.meta.targets.nativeFields(runtimeKind, "subagent"), runtimeKind);
  const hasCatalog = runtimeKind !== "antigravity";
  return (
    <OptionGroup title={hasCatalog ? "Model and effort" : "Model"}>
      <OptionRowFrame
        labelId={labelId}
        label="Model"
        nativeKey={keys.model}
        description={
          <span className="text-xs text-muted-foreground">
            {workspace === null && hasCatalog
              ? `Open a workspace to pick from the models of ${label}.`
              : `Sets the model that ${label} runs the subagent with.`}
          </span>
        }
      >
        <Combobox
          value={choice.model ?? ""}
          options={modelChoices}
          placeholder={isLoading ? "Loading models…" : SESSION_OPTION.label}
          searchPlaceholder={`Search ${label} models`}
          emptyText="No model matches."
          triggerAriaLabelledBy={labelId}
          onValueChange={(value) => {
            const model = value === "" ? null : value;
            const allowed = effortsFor(runtimeKind, options, model);
            setChoice({
              model,
              effort: choice.effort && allowed.includes(choice.effort) ? choice.effort : null,
            });
          }}
        />
      </OptionRowFrame>
      {hasCatalog ? (
        <OptionRowFrame
          labelId={effortId}
          label="Reasoning effort"
          nativeKey={keys.effort}
          description={
            <span className="text-xs text-muted-foreground">
              <CodeText
                text={
                  runtimeKind === "opencode"
                    ? "Sets the variant of the model. OpenCode writes it into `model` after a `#`."
                    : "Sets how much the model thinks before it answers."
                }
              />
            </span>
          }
        >
          <Combobox
            value={choice.effort ?? ""}
            searchable={false}
            disabled={noEffort}
            options={noEffort ? [] : effortChoices}
            placeholder={effortPlaceholder(runtimeKind, choice.model, noEffort)}
            triggerAriaLabelledBy={effortId}
            onValueChange={(value) => setChoice({ ...choice, effort: value === "" ? null : value })}
          />
        </OptionRowFrame>
      ) : null}
      {issues.length > 0 ? (
        <div className="px-4 py-2">
          <FieldIssues issues={issues} />
        </div>
      ) : null}
    </OptionGroup>
  );
}

/**
 * The model catalogs that the form needs: each runtime of a subagent, and Claude for a skill, whose
 * `model` option picks a Claude model. Antigravity has fixed tiers.
 */
export const useModelCatalogs = (form: SectionProps["form"]) => {
  const { workspace } = useAgentAssetScope();
  const { loadRepoRuntimeCatalog } = useRuntimeDefinitionsContext();
  const { kind, runtimes } = form.state;
  const catalogRuntimes = useMemo(() => {
    if (kind === "subagent") return runtimes.filter((runtimeKind) => runtimeKind !== "antigravity");
    return kind === "skill" && runtimes.includes("claude") ? (["claude"] as const) : [];
  }, [kind, runtimes]);
  const { resources } = useRuntimeModelCatalogs({
    repoPath: workspace?.repoPath ?? null,
    runtimeKinds: catalogRuntimes,
    enabledRuntimeKinds: catalogRuntimes,
    loadRuntimeCatalog: loadRepoRuntimeCatalog,
  });
  return (runtimeKind: RuntimeKind) => {
    const resource = resources.find((item) => item.runtimeKind === runtimeKind);
    return { catalog: resource?.catalog ?? null, isLoading: resource?.isLoading ?? false };
  };
};
