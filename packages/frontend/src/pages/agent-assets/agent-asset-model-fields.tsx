import type {
  AgentAssetModelChoice,
  AgentAssetNativeField,
  RuntimeKind,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { useRuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  type RuntimeModelCatalogResource,
  useRuntimeModelCatalogs,
} from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import { effortLabel } from "@/lib/effort-label";
import { type ReactElement, useId, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { SESSION_MODEL } from "./agent-asset-form-model";
import { FieldIssues, type SectionProps } from "./agent-asset-form-sections";
import { runtimeLabel } from "./agent-asset-labels";
import { CodeText } from "./agent-asset-code-text";
import { OptionGroup, OptionRowFrame } from "./agent-asset-option-rows";
import { useAgentAssetScope } from "./agent-asset-scope";
import { type ModelOption, modelOptions } from "./agent-asset-model-options";

const SESSION_OPTION = { value: "", label: "Same as the main session" };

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

/** A new model keeps the effort only when it has that effort. */
const choiceWithModel = (
  choice: AgentAssetModelChoice,
  model: string | null,
  efforts: readonly string[],
): AgentAssetModelChoice => {
  if (model === choice.model) return choice;
  return {
    model,
    effort: choice.effort && efforts.includes(choice.effort) ? choice.effort : null,
  };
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

const effortPlaceholder = (
  runtimeKind: RuntimeKind,
  model: string | null,
  catalog: AgentModelCatalog | null,
  noEffort: boolean,
) => {
  if (runtimeKind === "opencode" && model === null) return "Pick a model first";
  // Only loaded models can tell that a runtime or a model has no effort.
  return catalog && noEffort ? "No effort setting" : DEFAULT_EFFORT.label;
};

/**
 * The failure of the last read of the models, on the label line, so the row keeps its height. The
 * full message opens on keyboard focus in the row, which must have the class `group`.
 */
export function ModelReadFailure({
  resource,
}: {
  resource: RuntimeModelCatalogResource | null;
}): ReactElement | null {
  if (!resource?.error) return null;
  return (
    <span role="alert" className="flex min-w-0 flex-1 items-baseline gap-2">
      <span
        className="line-clamp-1 text-xs text-destructive group-has-[:focus-visible]:line-clamp-none dark:text-destructive-muted"
        title={resource.error}
      >
        {resource.error}
      </span>
      <Button
        type="button"
        variant="outline"
        size="xs"
        className="-my-1"
        disabled={resource.isLoading}
        onClick={() => void resource.retry()}
      >
        Retry
      </Button>
    </span>
  );
}

/** The model and the reasoning effort that one runtime runs the subagent with. */
export function RuntimeModelFields({
  form,
  runtimeKind,
  modelResource,
}: SectionProps & {
  runtimeKind: RuntimeKind;
  modelResource: RuntimeModelCatalogResource | null;
}): ReactElement {
  const catalog = modelResource?.catalog ?? null;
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
        className="group"
        labelId={labelId}
        label="Model"
        nativeKey={keys.model}
        extras={<ModelReadFailure resource={modelResource} />}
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
          placeholder={modelResource?.isLoading ? "Loading models…" : SESSION_OPTION.label}
          searchPlaceholder={`Search ${label} models`}
          emptyText="No model matches."
          triggerAriaLabelledBy={labelId}
          onValueChange={(value) => {
            const model = value === "" ? null : value;
            setChoice(choiceWithModel(choice, model, effortsFor(runtimeKind, options, model)));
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
            placeholder={effortPlaceholder(runtimeKind, choice.model, catalog, noEffort)}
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
  const { checkout } = useAgentAssetScope();
  const { loadRepoRuntimeCatalog } = useRuntimeDefinitionsContext();
  const { kind, runtimes } = form.state;
  const catalogRuntimes = useMemo(() => {
    if (kind === "subagent") return runtimes.filter((runtimeKind) => runtimeKind !== "antigravity");
    return kind === "skill" && runtimes.includes("claude") ? (["claude"] as const) : [];
  }, [kind, runtimes]);
  const { resources } = useRuntimeModelCatalogs({
    checkout,
    runtimeKinds: catalogRuntimes,
    enabledRuntimeKinds: catalogRuntimes,
    loadRuntimeCatalog: loadRepoRuntimeCatalog,
  });
  return (runtimeKind: RuntimeKind): RuntimeModelCatalogResource | null =>
    resources.find((item) => item.runtimeKind === runtimeKind) ?? null;
};
