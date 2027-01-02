import {
  type AgentModelDefault,
  type ModelDefaultSlot,
  type ModelRef,
  type ModelSettings,
  resolveRuntimeProfileId,
  type RunnerId,
  toModelRef,
} from "@openducktor/contracts";
import {
  disabledSelectionMessage,
  excludedCatalogModel,
  findCatalogModel,
  modelChoiceReader,
  modelSettingsLevel,
  modelSettingsLevels,
  ownModel,
  resolveModelSlot,
  resolveSavedModelAlias,
} from "@openducktor/core";
import {
  isRuntimeLoading,
  type ModelListRow,
  type RunnerModelCatalog,
  type RunnerRuntimes,
} from "./model-list";

export type ModelRole = { readonly role: string; readonly label: string };

/** A catalog with the profile that reads it. A profile without a catalog still loads or failed. */
export type ProfileModelCatalog = RunnerModelCatalog & { runtimeProfileId: string };

export const modelSlotKey = (slot: ModelDefaultSlot): string =>
  slot.kind === "role" ? `role:${slot.roleId}` : slot.kind;

export const modelSlotLabel = (slot: ModelDefaultSlot, roles: readonly ModelRole[]): string => {
  if (slot.kind === "default") return "Default model";
  if (slot.kind === "naming") return "Naming model";
  return roles.find(({ role }) => role === slot.roleId)?.label ?? slot.roleId;
};

/** The rows of a table of default models. */
export const modelSlots = (roles: readonly ModelRole[]): ModelDefaultSlot[] => [
  { kind: "default" },
  { kind: "naming" },
  ...roles.map(({ role }): ModelDefaultSlot => ({ kind: "role", roleId: role })),
];

export type ModelProblem = "off" | "missing";

/**
 * Why a runner cannot use a model, or null. Only for a runner that reported its runtime profiles: a
 * profile without an entry in `catalogs` is then one that it does not run.
 */
export const modelProblemOnRunner = (
  catalogs: readonly ProfileModelCatalog[],
  runnerId: RunnerId,
  model: AgentModelDefault,
): ModelProblem | null => {
  const profileId = resolveRuntimeProfileId(model.runtimeKind, model.runtimeProfileId);
  const profile = catalogs.find(
    (entry) => entry.runnerId === runnerId && entry.runtimeProfileId === profileId,
  );
  if (!profile) return "missing";
  if (!profile.catalog) return null;
  if (disabledSelectionMessage(profile.catalog, model)) return "off";
  const current = resolveSavedModelAlias(profile.catalog, model);
  return findCatalogModel(profile.catalog, current) ? null : "missing";
};

export type ModelDefaultRow = {
  key: string;
  slot: ModelDefaultSlot;
  label: string;
  /** The value that this level sets. */
  own: AgentModelDefault | null;
  /** The value that applies in this level, and the runner of its level. Null means all runners. */
  effective: { model: AgentModelDefault; runnerId: RunnerId | null } | null;
  /** The runners with their own value, for the view of all runners. */
  exceptions: readonly RunnerId[];
  /**
   * Why the model does not work: the level turned it off, or no runner that uses the value has it.
   * An exception of one runner and a runner without the model are no problems of the shared value.
   * A role that follows the default model has none, because the default model shows it.
   */
  problem: ModelProblem | null;
  /** The model of a problem that the level can turn on. */
  offModel: ModelRef | null;
  /** No level sets this default itself. A role then uses the default model. */
  isInherited: boolean;
  /** The first catalog that can name the model still loads. */
  isLoading: boolean;
};

/** The problem of a model that no runner can use. Null while one of them can. */
const commonProblem = (problems: readonly (ModelProblem | null)[]): ModelProblem | null => {
  if (!problems.length || problems.includes(null)) return null;
  // A model that is off can turn on, so it comes before a missing one.
  return problems.includes("off") ? "off" : "missing";
};

/** The default, naming and role models of a level, with the value that applies. */
export const buildModelDefaultRows = ({
  settings,
  runnerId,
  roles,
  catalogs,
  runtimes,
  isPending = false,
}: {
  settings: ModelSettings;
  runnerId: RunnerId | null;
  roles: readonly ModelRole[];
  catalogs: readonly ProfileModelCatalog[];
  /** The online runners that reported their runtimes, also one without an enabled profile. */
  runtimes: readonly RunnerRuntimes[];
  /** An online runner did not report its runtimes yet, so their catalogs are unknown. */
  isPending?: boolean;
}): ModelDefaultRow[] => {
  const level = modelSettingsLevel(settings, runnerId);
  const readChoice = modelChoiceReader(settings, runnerId);
  /** A saved default can use another ID of a model than the choice that turned it off. */
  const offModelOf = (model: AgentModelDefault): ModelRef | null => {
    const entry = catalogs
      .flatMap(({ catalog, runtimeKind }) =>
        catalog && runtimeKind === model.runtimeKind
          ? (excludedCatalogModel(catalog, model) ?? [])
          : [],
      )
      .at(0);
    const ref = toModelRef({ ...model, modelId: entry?.modelId ?? model.modelId });
    return readChoice(ref).enabled ? null : ref;
  };
  const reportedRunners = runtimes.map((entry) => entry.runnerId);
  return modelSlots(roles).map((slot) => {
    const resolved = resolveModelSlot(modelSettingsLevels(settings, runnerId), slot);
    const effective = resolved && { model: resolved.model, runnerId: resolved.level.runnerId };
    const affected = reportedRunners.filter((id) =>
      runnerId === null
        ? resolveModelSlot(modelSettingsLevels(settings, id), slot)?.level.runnerId === null
        : id === runnerId,
    );
    const exceptions =
      runnerId === null
        ? settings.levels.flatMap((entry) =>
            entry.runnerId !== null && ownModel(entry, slot) ? [entry.runnerId] : [],
          )
        : [];
    // The default model names its own problems, and not the roles that follow it.
    const isSet = resolved !== null && ownModel(resolved.level, slot) !== null;
    const offModel = isSet ? offModelOf(resolved.model) : null;
    const problems = isSet
      ? affected.map((id) => modelProblemOnRunner(catalogs, id, resolved.model))
      : [];
    return {
      key: modelSlotKey(slot),
      slot,
      label: modelSlotLabel(slot, roles),
      own: ownModel(level, slot),
      effective,
      exceptions,
      problem: offModel ? "off" : commonProblem(problems),
      offModel,
      isInherited: !isSet,
      isLoading:
        resolved !== null &&
        isRuntimeLoading(catalogs, runnerId, resolved.model.runtimeKind, isPending),
    };
  });
};

/** A default that uses a model, with the text that names it. */
export type ModelUse = { label: string; model: AgentModelDefault };

const usesRow = (row: ModelListRow, { model }: ModelUse): boolean =>
  model.runtimeKind === row.model.runtimeKind &&
  model.providerId === row.model.providerId &&
  (model.modelId === row.model.modelId || row.aliases.includes(model.modelId));

/** The defaults that use the model of a row. */
export const modelUsesOfRow = (row: ModelListRow, uses: readonly ModelUse[]): ModelUse[] =>
  uses.filter((use) => usesRow(row, use));
