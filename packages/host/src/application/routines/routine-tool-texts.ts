import {
  type Routine,
  type RoutineApprovalDetails,
  type RoutineApprovalReview,
  type RoutineToolView,
  ROUTINE_WORK_LOCATION_LABELS,
  RUNTIME_DESCRIPTORS_BY_KIND,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { canonicalTargetBranch } from "../../domain/task/task-branch-policy";
import type { RunnerRegistryPort } from "../../ports/runner-registry-port";
import { findWorkspaceSessionRole } from "../workspaces/find-workspace-session-role";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-model";
import { readDueTimes } from "../../domain/routines/routine-decisions";
import { isSameSetting } from "../../domain/routines/routine-settings";

type Settings = Routine["settings"];
type SettingDifference = Extract<RoutineApprovalReview, { action: "update" }>["changes"][number];

export type RoutineTextDependencies = {
  registry: Pick<RunnerRegistryPort, "list">;
  settings: Pick<WorkspaceSettingsService, "listCustomAgentRoles">;
};

const sessionsToKeepText = (count: number | null) => (count === null ? "All" : String(count));

/** The model of a Routine as `odt_create_routine` accepts it. */
export const toolModelOf = ({
  runtimeKind,
  runtimeProfileId,
  providerId,
  modelId,
  variant,
  speed,
}: Settings["model"]): RoutineToolView["model"] => ({
  runtimeKind,
  ...(runtimeProfileId !== undefined && { runtimeProfileId }),
  providerId,
  modelId,
  effort: variant ?? null,
  ...(speed !== undefined && { speed }),
});

const modelText = ({
  runtimeKind,
  runtimeProfileId,
  providerId,
  modelId,
  variant,
  speed,
  profileId,
}: Settings["model"]) =>
  [
    RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label,
    // The default profile has the ID of its harness.
    ...(runtimeProfileId && runtimeProfileId !== runtimeKind ? [runtimeProfileId] : []),
    // Only OpenCode has more than one provider. Another harness is its own provider.
    ...(providerId === runtimeKind ? [] : [providerId]),
    modelId,
    ...(variant ? [variant] : []),
    ...(speed ? [speed] : []),
    // An OpenCode agent can carry its own permissions, so each review names it.
    ...(profileId ? [`agent ${profileId}`] : []),
  ].join(" · ");

/** The runners and the roles that the texts name, read once for all Routines of a call. */
type RoutineTextSources = {
  runners: readonly { runnerId: string; displayName: string }[];
  settings: RoutineTextDependencies["settings"];
};

/** The names of the runner and of the role of a Routine. */
const namesOf = (
  { runnerId, customAgentRoleId }: Pick<Settings, "runnerId" | "customAgentRoleId">,
  { runners, settings }: RoutineTextSources,
) =>
  Effect.gen(function* () {
    return {
      runner:
        runnerId === null
          ? null
          : (runners.find((row) => row.runnerId === runnerId)?.displayName ?? runnerId),
      role:
        customAgentRoleId === null
          ? null
          : ((yield* findWorkspaceSessionRole(settings, customAgentRoleId))?.name ??
            "Deleted role"),
    };
  });

/** The texts that the reviews of a new and of a changed Routine share. */
const sharedTexts = (values: Settings) => ({
  prompt: values.prompt,
  model: modelText(values.model),
  workLocation: ROUTINE_WORK_LOCATION_LABELS[values.workLocation],
  targetBranch: canonicalTargetBranch(values.targetBranch),
  sessionsToKeep: sessionsToKeepText(values.sessionsToKeep),
});

const textsOf = (values: Settings, sources: RoutineTextSources) =>
  Effect.gen(function* () {
    const { runner, role } = yield* namesOf(values, sources);
    const { text } = yield* Effect.fromResult(readDueTimes({ settings: values }));
    return {
      ...sharedTexts(values),
      name: values.name,
      schedule: `${text} (${values.schedule.timeZone})`,
      runnerId: runner ?? "No runner",
      customAgentRoleId: role ?? "No role",
    } satisfies Record<keyof Settings, string>;
  });

/** The texts that show the settings of a Routine to the user and to agents. */
export const createRoutineTexts = ({ registry, settings }: RoutineTextDependencies) => {
  const readSources = Effect.gen(function* () {
    const { runners } = yield* registry.list();
    const roles = yield* Effect.cached(settings.listCustomAgentRoles());
    return {
      runners,
      settings: { listCustomAgentRoles: () => roles },
    } satisfies RoutineTextSources;
  });
  return {
    readSources,
    names: namesOf,
    /** Describes what a new or resumed Routine will do. */
    details: (values: Settings, scheduleText: string, nextRunAt: number) =>
      Effect.gen(function* () {
        const { runner, role } = yield* namesOf(values, yield* readSources);
        return {
          ...sharedTexts(values),
          scheduleText,
          nextRunAt: new Date(nextRunAt).toISOString(),
          timeZone: values.schedule.timeZone,
          runner: runner ?? "No runner",
          role,
        } satisfies RoutineApprovalDetails;
      }),
    /** Lists each changed setting, old and new. */
    differences: (before: Settings, after: Settings) =>
      Effect.gen(function* () {
        const sources = yield* readSources;
        const [old, next] = yield* Effect.all([textsOf(before, sources), textsOf(after, sources)]);
        return SETTINGS.flatMap(([key, setting]): SettingDifference[] =>
          isSameSetting(before, after, key)
            ? []
            : [{ setting, before: old[key], after: next[key] }],
        );
      }),
  };
};

const SETTING_LABELS = {
  name: "Name",
  prompt: "Prompt",
  schedule: "Schedule",
  model: "Model",
  runnerId: "Runner",
  workLocation: "Work location",
  targetBranch: "Target branch",
  customAgentRoleId: "Custom role",
  sessionsToKeep: "Sessions to keep",
} satisfies Record<keyof Settings, string>;
// SAFETY: the keys of `SETTING_LABELS` are exactly the settings.
const SETTINGS = Object.entries(SETTING_LABELS) as [keyof Settings, string][];
