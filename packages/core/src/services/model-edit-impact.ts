import {
  type ModelDefaultUse,
  type ModelRef,
  modelRefKey,
  type ModelSettings,
  type ModelSettingsEdit,
  type ModelSettingsImpact,
  type ModelSettingsUpdateInput,
  type RunnerId,
} from "@openducktor/contracts";
import {
  applyModelSettingsEdit,
  mergeModelDefaults,
  modelChoiceReader,
  type ModelDefaults,
  modelSettingsLevel,
  modelSettingsLevels,
  ownModel,
  resolveModelSlot,
  savedModelSlots,
} from "./model-settings";

/** The saved models of a repository, for the runners that use them. */
export type RepositoryModels = ModelDefaults & {
  workspaceId: string;
  workspaceName: string;
  runnerIds: readonly RunnerId[];
};

/**
 * Who reads the settings of a repository. A trusted shared file can differ between two checkouts, so
 * each readable runner reads its own. The server answers, with `readBy` null, for the other runners
 * and for a repository without a runner.
 */
export const repositoryReadTargets = (
  runnerIds: readonly RunnerId[],
  isReadable: (runnerId: RunnerId) => boolean,
): { readBy: RunnerId | null; runnerIds: RunnerId[] }[] => {
  const readable = runnerIds.filter(isReadable);
  const others = runnerIds.filter((runnerId) => !isReadable(runnerId));
  return [
    ...readable.map((runnerId) => ({ readBy: runnerId, runnerIds: [runnerId] })),
    ...(others.length || !readable.length ? [{ readBy: null, runnerIds: others }] : []),
  ];
};

/** A use with the runners that it applies to. Null for a default that every runner can use. */
type AppliedUse = ModelDefaultUse & { runnerIds: readonly RunnerId[] | null };

const usesOf = (
  defaults: ModelDefaults,
  owner: ModelDefaultUse["owner"],
  runnerIds: AppliedUse["runnerIds"],
): AppliedUse[] =>
  savedModelSlots(defaults).map(({ slot, model }) => ({ owner, slot, model, runnerIds }));

/** Names a use in one list. The same default of two checkouts has one key. */
export const modelDefaultUseKey = ({ owner, slot, model }: ModelDefaultUse): string =>
  JSON.stringify([
    owner.type === "level" ? [owner.runnerId] : ["repository", owner.workspaceId],
    slot.kind === "role" ? ["role", slot.roleId] : slot.kind,
    modelRefKey(model),
  ]);

/** Two checkouts of a repository mostly give the same defaults, so each default shows once. */
const distinctUses = (uses: readonly AppliedUse[]): AppliedUse[] => {
  const distinct = new Map<string, AppliedUse>();
  for (const use of uses) {
    const key = modelDefaultUseKey(use);
    const runnerIds = [...(distinct.get(key)?.runnerIds ?? []), ...(use.runnerIds ?? [])];
    // A repository without a runner can get any runner later, like a shared default.
    distinct.set(key, { ...use, runnerIds: runnerIds.length ? runnerIds : null });
  }
  return [...distinct.values()];
};

/**
 * The defaults that a level can use: for a runner, the values that apply there and the defaults of
 * its repositories. For all runners, every saved default.
 */
export const listModelDefaultUses = (
  settings: ModelSettings,
  runnerId: RunnerId | null,
  repositories: readonly RepositoryModels[],
): AppliedUse[] => {
  const ofRepositories = distinctUses(
    repositories
      .filter(({ runnerIds }) => runnerId === null || runnerIds.includes(runnerId))
      .flatMap((repository) => {
        const { workspaceId, workspaceName, runnerIds } = repository;
        return usesOf(repository, { type: "repository", workspaceId, workspaceName }, runnerIds);
      }),
  );
  if (runnerId === null) {
    const runnerLevels = settings.levels.filter((level) => level.runnerId !== null);
    return [
      ...[modelSettingsLevel(settings, null), ...runnerLevels].flatMap((level) =>
        usesOf(
          level,
          { type: "level", runnerId: level.runnerId },
          level.runnerId === null ? null : [level.runnerId],
        ),
      ),
      ...ofRepositories,
    ];
  }
  const levels = modelSettingsLevels(settings, runnerId);
  const applied = savedModelSlots(mergeModelDefaults(levels)).flatMap(({ slot }): AppliedUse[] => {
    const resolved = resolveModelSlot(levels, slot);
    // A role without its own value follows the default model, which has its own entry.
    if (!resolved || !ownModel(resolved.level, slot)) return [];
    const owner = { type: "level", runnerId: resolved.level.runnerId } as const;
    return [{ owner, slot, model: resolved.model, runnerIds: [runnerId] }];
  });
  return [...applied, ...ofRepositories];
};

/** An edit that can turn models off. The edit of a default model cannot. */
export type TurnOffEdit = Exclude<ModelSettingsEdit, { type: "default" }>;

export const canTurnModelsOff = (edit: ModelSettingsEdit): edit is TurnOffEdit =>
  edit.type === "reset" || (edit.type === "choices" && edit.enabled === false);

/** Tells which models an edit turns off on a runner, or for all runners with null. */
const turnOffReader = (settings: ModelSettings, edited: ModelSettings) => {
  const readers = new Map<RunnerId | null, (model: ModelRef) => boolean>();
  return (level: RunnerId | null, model: ModelRef): boolean => {
    let turnsOff = readers.get(level);
    if (!turnsOff) {
      const before = modelChoiceReader(settings, level);
      const after = modelChoiceReader(edited, level);
      turnsOff = (ref) => before(ref).enabled && !after(ref).enabled;
      readers.set(level, turnsOff);
    }
    return turnsOff(model);
  };
};

/**
 * What an edit breaks, or null when it turns no model off. A default breaks when the edit turns its
 * model off on a runner that it applies to. A shared edit thus keeps the default of a runner that
 * has the model on with an exception, and the removal of that exception breaks it. Only the defaults
 * that stay after the edit count, because a reset also removes defaults.
 */
export const modelEditImpact = (
  settings: ModelSettings,
  { edit, aliases = [] }: Pick<ModelSettingsUpdateInput, "edit" | "aliases">,
  repositories: readonly RepositoryModels[],
  failures: ModelSettingsImpact["failures"],
): ModelSettingsImpact | null => {
  if (!canTurnModelsOff(edit)) return null;
  const edited = applyModelSettingsEdit(settings, edit);
  const turnsOff = turnOffReader(settings, edited);
  const models =
    edit.type === "reset" ? modelSettingsLevel(settings, edit.runnerId).choices : edit.models;
  const levels =
    edit.runnerId === null
      ? [null, ...settings.levels.map(({ runnerId }) => runnerId)]
      : [edit.runnerId];
  if (!models.some((model) => levels.some((level) => turnsOff(level, model)))) return null;

  const listed = new Map(
    aliases.flatMap(({ model, modelIds }) =>
      modelIds.map((modelId) => [modelRefKey({ ...model, modelId }), model] as const),
    ),
  );
  const uses = listModelDefaultUses(edited, edit.runnerId, repositories).flatMap(
    ({ runnerIds, ...use }) => {
      // A saved default can name its model with an alias.
      const names = [use.model, listed.get(modelRefKey(use.model)) ?? use.model];
      const breaks = (runnerIds ?? [edit.runnerId]).some((level) =>
        names.some((model) => turnsOff(level, model)),
      );
      return breaks ? [use] : [];
    },
  );
  return { uses, failures };
};

/** True when the user accepted every part of an impact. */
export const isImpactConfirmed = (
  impact: ModelSettingsImpact,
  confirmed: ModelSettingsImpact | undefined,
): boolean => {
  const keysOf = ({ uses, failures }: ModelSettingsImpact) => [
    ...uses.map(modelDefaultUseKey),
    ...failures.map(({ workspaceId, runnerId }) => JSON.stringify([workspaceId, runnerId])),
  ];
  const accepted = new Set(confirmed && keysOf(confirmed));
  return keysOf(impact).every((key) => accepted.has(key));
};
