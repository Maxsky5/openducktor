import {
  type RoutineChanges,
  type RoutineSettings,
  resolveRuntimeProfileId,
  routineSettingsSchema,
} from "@openducktor/contracts";
import { Equal } from "effect";
import type { SavedRoutine } from "./routine";

type SavedSettings = SavedRoutine["settings"];

export const applyChanges = <RunnerId extends string | null>(
  settings: SavedSettings & { runnerId: RunnerId },
  changes: RoutineChanges,
): SavedSettings & { runnerId: RunnerId | string } => ({
  name: changes.name ?? settings.name,
  prompt: changes.prompt ?? settings.prompt,
  schedule: changes.schedule ?? settings.schedule,
  model: changes.model ?? settings.model,
  runnerId: changes.runnerId ?? settings.runnerId,
  workLocation: changes.workLocation ?? settings.workLocation,
  targetBranch: changes.targetBranch ?? settings.targetBranch,
  // Null is a value of these two settings: no role, and all sessions.
  customAgentRoleId:
    changes.customAgentRoleId === undefined
      ? settings.customAgentRoleId
      : changes.customAgentRoleId,
  sessionsToKeep:
    changes.sessionsToKeep === undefined ? settings.sessionsToKeep : changes.sessionsToKeep,
});

export const hasScheduleChange = (
  { settings }: Pick<SavedRoutine, "settings">,
  { schedule }: RoutineChanges,
): boolean => schedule !== undefined && !Equal.equals(settings.schedule, schedule);

/** The settings with the profile that a model without one uses, so both forms compare equal. */
const comparable = ({ model, ...values }: SavedSettings): SavedSettings => ({
  ...values,
  model: {
    ...model,
    runtimeProfileId: resolveRuntimeProfileId(model.runtimeKind, model.runtimeProfileId),
  },
});

export const isSameSetting = (
  before: SavedSettings,
  after: SavedSettings,
  key: keyof SavedSettings,
): boolean => Equal.equals(comparable(before)[key], comparable(after)[key]);

const SETTING_KEYS = routineSettingsSchema.keyof().options;
const keysOf = (changes: RoutineChanges) =>
  SETTING_KEYS.filter((key) => changes[key] !== undefined);

/** The changes that give a setting another value. */
export const effectiveChanges = (
  settings: SavedSettings,
  changes: RoutineChanges,
): RoutineChanges => {
  const after = applyChanges(settings, changes);
  const effective = { ...changes };
  for (const key of keysOf(changes)) if (isSameSetting(settings, after, key)) delete effective[key];
  return effective;
};

/**
 * Tells if each setting that the user saw still has its value. An edit shows only the settings of
 * `changes`, and a resume shows all settings.
 */
export const matchesReviewed = (
  settings: SavedSettings,
  reviewed: SavedSettings,
  changes?: RoutineChanges,
): boolean =>
  (changes ? keysOf(changes) : SETTING_KEYS).every((key) => isSameSetting(reviewed, settings, key));

/** The settings of a run. An active Routine always has a runner. */
export const runnableSettings = (settings: SavedSettings): RoutineSettings | null =>
  settings.runnerId === null ? null : { ...settings, runnerId: settings.runnerId };
