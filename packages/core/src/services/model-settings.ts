import {
  type AgentModelDefault,
  type DisabledProviderModels,
  jsonValuesEqual,
  type ModelChoice,
  type ModelDefaultSlot,
  type ModelDefaultsLevel,
  type ModelRef,
  modelRefKey,
  type ModelSettings,
  type ModelSettingsEdit,
  type ModelSettingsLevel,
  type NamingModel,
  resolveRuntimeProfileId,
  type RunnerId,
  type RuntimeKind,
  toModelRef,
} from "@openducktor/contracts";
import { mergeDisabledModels } from "./model-availability";

/** The default models of one level. A repository config and a model settings level have this shape. */
export type ModelDefaults = {
  defaultModel?: AgentModelDefault | undefined;
  namingModel?: NamingModel | undefined;
  agentDefaults: Partial<Record<string, AgentModelDefault>>;
};

/**
 * The first level that has a value wins, from specific to general. In a level, the role model wins
 * over the default model.
 */
export const resolveModelDefault = <Level extends ModelDefaults>(
  levels: readonly Level[],
  roleId: string | null,
): { model: AgentModelDefault; level: Level } | null => {
  for (const level of levels) {
    const model = (roleId === null ? undefined : level.agentDefaults[roleId]) ?? level.defaultModel;
    if (model) return { model, level };
  }
  return null;
};

export const resolveNamingModel = <Level extends ModelDefaults>(
  levels: readonly Level[],
): { model: NamingModel; level: Level } | null => {
  for (const level of levels) if (level.namingModel) return { model: level.namingModel, level };
  return null;
};

/** The model that a level sets for a slot itself. A role without one follows the default model. */
export const ownModel = (
  level: ModelDefaults,
  slot: ModelDefaultSlot,
): AgentModelDefault | null => {
  if (slot.kind === "default") return level.defaultModel ?? null;
  if (slot.kind === "naming") return level.namingModel ?? null;
  return level.agentDefaults[slot.roleId] ?? null;
};

/** The defaults that a level sets itself. */
export const savedModelSlots = (
  level: ModelDefaults,
): { slot: ModelDefaultSlot; model: AgentModelDefault }[] => {
  const slots: ModelDefaultSlot[] = [
    { kind: "default" },
    { kind: "naming" },
    ...Object.keys(level.agentDefaults)
      .sort()
      .map((roleId): ModelDefaultSlot => ({ kind: "role", roleId })),
  ];
  return slots.flatMap((slot) => {
    const model = ownModel(level, slot);
    return model ? [{ slot, model }] : [];
  });
};

export const resolveModelSlot = <Level extends ModelDefaults>(
  levels: readonly Level[],
  slot: ModelDefaultSlot,
) =>
  slot.kind === "naming"
    ? resolveNamingModel(levels)
    : resolveModelDefault(levels, slot.kind === "role" ? slot.roleId : null);

/** One set of defaults that resolves as `levels` do. */
export const mergeModelDefaults = (levels: readonly ModelDefaults[]): ModelDefaults => {
  const agentDefaults: ModelDefaults["agentDefaults"] = {};
  for (const roleId of new Set(levels.flatMap((level) => Object.keys(level.agentDefaults)))) {
    const resolved = resolveModelDefault(levels, roleId);
    if (resolved) agentDefaults[roleId] = resolved.model;
  }
  return {
    defaultModel: resolveModelDefault(levels, null)?.model,
    namingModel: resolveNamingModel(levels)?.model,
    agentDefaults,
  };
};

const emptyLevel = (runnerId: RunnerId | null): ModelSettingsLevel => ({
  runnerId,
  choices: [],
  agentDefaults: {},
});

export const EMPTY_MODEL_SETTINGS: ModelSettings = { levels: [] };

/** The saved values of one level. */
export const modelSettingsLevel = (
  settings: ModelSettings,
  runnerId: RunnerId | null,
): ModelSettingsLevel =>
  settings.levels.find((level) => level.runnerId === runnerId) ?? emptyLevel(runnerId);

/** The levels of a runner, from specific to general. Without a runner, only the shared level. */
export const modelSettingsLevels = (
  settings: ModelSettings,
  runnerId: RunnerId | null,
): ModelSettingsLevel[] => [
  ...(runnerId === null ? [] : [modelSettingsLevel(settings, runnerId)]),
  modelSettingsLevel(settings, null),
];

/** The default models that a repository on a runner inherits, without the choices of the levels. */
export const inheritedModelDefaults = (
  settings: ModelSettings,
  runnerId: RunnerId | null,
): ModelDefaultsLevel[] =>
  modelSettingsLevels(settings, runnerId).map(({ choices: _choices, ...defaults }) => defaults);

type ChoiceValues = { enabled: boolean; favorite: boolean };
const DEFAULT_CHOICE: ChoiceValues = { enabled: true, favorite: false };

const choicesByKey = (level: ModelSettingsLevel): Map<string, ModelChoice> =>
  new Map(level.choices.map((choice) => [modelRefKey(choice), choice]));

/** Reads the effective choices of a level. A new model is on and is not a favorite. */
export const modelChoiceReader = (settings: ModelSettings, runnerId: RunnerId | null) => {
  const levels = modelSettingsLevels(settings, runnerId).map(choicesByKey);
  return (model: ModelRef): ChoiceValues => {
    const key = modelRefKey(model);
    const first = <Name extends keyof ChoiceValues>(name: Name) =>
      levels.map((level) => level.get(key)?.[name]).find((value) => value !== undefined) ??
      DEFAULT_CHOICE[name];
    return { enabled: first("enabled"), favorite: first("favorite") };
  };
};

/** The models that a level names, with their effective choices. */
const effectiveChoices = (settings: ModelSettings, runnerId: RunnerId | null) => {
  const read = modelChoiceReader(settings, runnerId);
  const models = new Map<string, ModelRef>();
  for (const level of modelSettingsLevels(settings, runnerId))
    for (const choice of level.choices) models.set(modelRefKey(choice), toModelRef(choice));
  return [...models.values()].map((model) => ({ model, ...read(model) }));
};

/** The models of a runtime that are off on a runner. */
export const disabledModelsFor = (
  settings: ModelSettings,
  runnerId: RunnerId | null,
  runtimeKind: RuntimeKind,
): DisabledProviderModels[] =>
  mergeDisabledModels(
    effectiveChoices(settings, runnerId).flatMap(({ model, enabled }) =>
      enabled || model.runtimeKind !== runtimeKind
        ? []
        : [{ providerId: model.providerId, modelIds: [model.modelId] }],
    ),
  );

export const favoriteModelsFor = (settings: ModelSettings, runnerId: RunnerId | null): ModelRef[] =>
  effectiveChoices(settings, runnerId).flatMap(({ model, favorite }) => (favorite ? [model] : []));

const comparableModel = (model: AgentModelDefault | NamingModel) => ({
  ...model,
  runtimeProfileId: resolveRuntimeProfileId(model.runtimeKind, model.runtimeProfileId),
});

const isSameModelDefault = (
  left: AgentModelDefault | NamingModel | undefined,
  right: AgentModelDefault | NamingModel | undefined,
): boolean =>
  left && right ? jsonValuesEqual(comparableModel(left), comparableModel(right)) : left === right;

/** Sets one default of a level, or clears it with null. A naming model has no profile or speed. */
export const withModelSlot = <Level extends ModelDefaults>(
  level: Level,
  slot: ModelDefaultSlot,
  model: AgentModelDefault | null,
): Level => {
  switch (slot.kind) {
    case "default":
      return { ...level, defaultModel: model ?? undefined };
    case "naming": {
      if (!model) return { ...level, namingModel: undefined };
      const { profileId: _profileId, speed: _speed, ...namingModel } = model;
      return { ...level, namingModel };
    }
    case "role": {
      const { [slot.roleId]: _previous, ...others } = level.agentDefaults;
      return { ...level, agentDefaults: model ? { ...others, [slot.roleId]: model } : others };
    }
  }
};

const withChoices = (
  settings: ModelSettings,
  edit: Extract<ModelSettingsEdit, { type: "choices" }>,
): ModelSettingsLevel => {
  const level = modelSettingsLevel(settings, edit.runnerId);
  // The value that the model has without this level.
  const inherited =
    edit.runnerId === null ? () => DEFAULT_CHOICE : modelChoiceReader(settings, null);
  const choices = choicesByKey(level);
  for (const model of edit.models) {
    const key = modelRefKey(model);
    const next: ModelChoice = { ...toModelRef(model), ...choices.get(key) };
    for (const name of ["enabled", "favorite"] as const) {
      const value = edit[name];
      if (value === undefined) continue;
      if (value === inherited(model)[name]) delete next[name];
      else next[name] = value;
    }
    if (next.enabled === undefined && next.favorite === undefined) choices.delete(key);
    else choices.set(key, next);
  }
  return { ...level, choices: [...choices.values()] };
};

const isEmptyLevel = ({ choices, defaultModel, namingModel, agentDefaults }: ModelSettingsLevel) =>
  !choices.length && !defaultModel && !namingModel && !Object.keys(agentDefaults).length;

const withLevel = (settings: ModelSettings, level: ModelSettingsLevel): ModelSettings => ({
  levels: [
    ...settings.levels.filter(({ runnerId }) => runnerId !== level.runnerId),
    ...(isEmptyLevel(level) ? [] : [level]),
  ],
});

/**
 * Applies one edit. A runner value that equals the value without it is not an exception, so the
 * edit removes it. An edit of the shared level keeps every exception.
 */
export const applyModelSettingsEdit = (
  settings: ModelSettings,
  edit: ModelSettingsEdit,
): ModelSettings => {
  switch (edit.type) {
    case "reset":
      return withLevel(settings, emptyLevel(edit.runnerId));
    case "choices":
      return withLevel(settings, withChoices(settings, edit));
    case "default": {
      const level = modelSettingsLevel(settings, edit.runnerId);
      const set = withModelSlot(level, edit.slot, edit.model);
      if (edit.runnerId === null || !edit.model) return withLevel(settings, set);
      const cleared = withModelSlot(level, edit.slot, null);
      const saved = resolveModelSlot([set], edit.slot)?.model;
      const without = resolveModelSlot([cleared, modelSettingsLevel(settings, null)], edit.slot);
      return withLevel(settings, isSameModelDefault(saved, without?.model) ? cleared : set);
    }
  }
};

/** A favorite edit changes the shared list, or the exception that the runner has for the model. */
export const favoriteEditFor = (
  settings: ModelSettings,
  runnerId: RunnerId,
  model: ModelRef,
  favorite: boolean,
): ModelSettingsEdit => {
  const exception = choicesByKey(modelSettingsLevel(settings, runnerId)).get(modelRefKey(model));
  return {
    type: "choices",
    runnerId: exception?.favorite === undefined ? null : runnerId,
    models: [model],
    favorite,
  };
};
