import type {
  GitBranch,
  ReusablePrompt,
  Routine,
  RoutineSettings,
  WorkspaceRecord,
} from "@openducktor/contracts";
import type { AgentModelSelection } from "@openducktor/core";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { useHostClient } from "../connection/client-connection-react";
import { sessionComparisonOptions } from "../git/session-comparison-options";
import { errorMessage } from "../lib/errors";
import { runtimeReadinessTargetForRuntime } from "../lib/runtime-readiness";
import { useRuntimeReadiness } from "../lib/use-runtime-readiness";
import { repoBranchesQueryOptions } from "../queries/git";
import { routineSchedulePreviewQueryOptions } from "../queries/routines";
import { toRepoSettingsInput } from "../queries/workspace";
import { customAgentRolesQueryOptions } from "../queries/workspace-sessions";
import { useSessionPromptInput } from "../sessions/composer/prompt-input/use-session-prompt-input";
import type { SessionMentionScope } from "../sessions/composer/session-mentions";
import { repoDefaultModelSelectionFor } from "../sessions/session-start-selection";
import { useWorkspaceSessionCreateModel } from "../workspace-sessions/create/use-workspace-session-create-model";
import { useDraftRepoConfig } from "../workspace-sessions/create/use-workspace-session-draft-core";
import { projectRoleChoices } from "../workspace-sessions/create/workspace-session-role-choices";
import { useChosenRunner } from "../workspace-sessions/use-session-subject-runner";
import {
  newRoutineFormValues,
  readRoutineForm,
  refusedRoutineSetting,
  routineFormChanges,
  type RoutineFormDefaults,
  type RoutineFormErrors,
  routineFormValues,
  routineScheduleOf,
  type RoutineFormValues,
} from "./routine-form-model";

const NO_BRANCHES: GitBranch[] = [];
// A saved prompt is text, and the host cannot expand a reusable prompt of a client.
const NO_PROMPTS: ReusablePrompt[] = [];

const NO_FAILURE = { fields: {}, message: null };

type RoutineWorkspace = Pick<WorkspaceRecord, "workspaceId" | "checkouts">;

/** The models, branches, roles, and references that the workspace and the runner offer. */
function useRoutineChoices(
  workspace: RoutineWorkspace,
  values: RoutineFormValues,
  change: (patch: Partial<RoutineFormValues>) => void,
) {
  const { choice, checkout, target } = useChosenRunner(workspace, values.runnerId);
  const repoConfig = useDraftRepoConfig(workspace.workspaceId, target);
  const roles = useQuery(customAgentRolesQueryOptions());
  const branches = useQuery({ ...repoBranchesQueryOptions(target), enabled: checkout !== null });
  const defaultModel = useMemo(
    () =>
      repoConfig.data ? repoDefaultModelSelectionFor(toRepoSettingsInput(repoConfig.data)) : null,
    [repoConfig.data],
  );
  const onSelectModel = useCallback(
    (selection: AgentModelSelection | null) =>
      change({
        model: selection?.runtimeKind ? { ...selection, runtimeKind: selection.runtimeKind } : null,
      }),
    [change],
  );
  const modelControl = useMemo(
    () => ({ selection: values.model, onSelectionChange: onSelectModel }),
    [onSelectModel, values.model],
  );
  const model = useWorkspaceSessionCreateModel(target, defaultModel, modelControl);
  const { selection, runtimeKind, runtimeProfileId } = model;
  const readiness = useRuntimeReadiness({
    runnerId: target?.runnerId ?? null,
    hasWorkspace: checkout !== null,
    runtimeTarget: runtimeKind
      ? runtimeReadinessTargetForRuntime(runtimeKind, runtimeProfileId)
      : { kind: "resolving" },
  });
  const promptInput = useSessionPromptInput({
    checkout,
    runtimeKind,
    runtimeProfileId,
    workingDirectory: checkout?.repoPath ?? "",
    identity: null,
    runtimeReadinessState: readiness.state,
    reusablePrompts: NO_PROMPTS,
  });
  // The host refuses a prompt with the context of a chat, so the prompt takes no session mention.
  const mentionScope = useMemo<SessionMentionScope | null>(
    () => (checkout ? { directory: null, modelCheckout: checkout } : null),
    [checkout],
  );
  const defaultTargetBranch = repoConfig.data?.defaultTargetBranch ?? null;
  const targetBranch = values.targetBranch ?? defaultTargetBranch;
  const allowUpstream = values.workLocation === "current_checkout";
  const branchChoices = useMemo(
    () =>
      sessionComparisonOptions(branches.data ?? NO_BRANCHES, targetBranch, {
        allowUpstream,
        defaultTarget: defaultTargetBranch,
      }),
    [allowUpstream, branches.data, defaultTargetBranch, targetBranch],
  );
  const roleChoices = useMemo(
    () => projectRoleChoices(roles.data, values.customAgentRoleId),
    [roles.data, values.customAgentRoleId],
  );
  const defaults = useMemo<RoutineFormDefaults>(
    () => ({
      model: selection?.runtimeKind ? { ...selection, runtimeKind: selection.runtimeKind } : null,
      runnerId: target?.runnerId ?? null,
      targetBranch: defaultTargetBranch,
    }),
    [defaultTargetBranch, selection, target?.runnerId],
  );
  return {
    runner: choice,
    model,
    promptInput,
    mentionScope,
    targetBranch,
    branches: { choices: branchChoices, isLoading: branches.isLoading },
    roles: { choices: roleChoices, isPending: roles.isPending },
    defaults,
    /** The choices that the form cannot show, or null. */
    readError: repoConfig.error ?? roles.error ?? branches.error,
    retryReads: () => {
      for (const query of [repoConfig, roles, branches]) if (query.isError) void query.refetch();
    },
  };
}

/**
 * The form of a new or a saved Routine. It shows the problems of a field after the first save, and
 * the problem that the host finds beside its field.
 */
export function useRoutineForm({
  workspaces,
  routine,
  workspaceId,
  resumeErrors,
  onSaved,
}: {
  workspaces: readonly RoutineWorkspace[];
  /** Null creates a Routine. */
  routine: Routine | null;
  /** The workspace of a new Routine. */
  workspaceId: string;
  /** What the resume of the Routine needs first. The save then also resumes it. */
  resumeErrors: RoutineFormErrors | null;
  onSaved: (routine: Routine) => void;
}) {
  const host = useHostClient();
  const [initial] = useState(() =>
    routine ? routineFormValues(routine) : newRoutineFormValues(workspaceId),
  );
  const [values, setValues] = useState(initial);
  const [isChecked, setIsChecked] = useState(false);
  const [failure, setFailure] = useState<{
    fields: RoutineFormErrors;
    /** The failure of the save that belongs to no field. */
    message: string | null;
  }>(() => {
    if (!resumeErrors) return NO_FAILURE;
    // The form already selects a runner in place of a removed one, so the runner has no problem.
    const { runnerId: _replaced, ...fields } = resumeErrors;
    return { fields, message: null };
  });
  const workspace = workspaces.find((entry) => entry.workspaceId === values.workspaceId) ?? {
    workspaceId: values.workspaceId,
    checkouts: [],
  };

  const change = useCallback((patch: Partial<RoutineFormValues>) => {
    setFailure(NO_FAILURE);
    setValues((current) => ({ ...current, ...patch }));
  }, []);
  // The runner, the model, and the branch belong to the workspace that the user leaves.
  const changeWorkspace = useCallback(
    (nextWorkspaceId: string) =>
      change({ workspaceId: nextWorkspaceId, runnerId: null, model: null, targetBranch: null }),
    [change],
  );
  const choices = useRoutineChoices(workspace, values, change);
  // The form shows its own problems only after the first save.
  const formErrors = useMemo(
    () => (isChecked ? readRoutineForm(values, choices.defaults).errors : null),
    [choices.defaults, isChecked, values],
  );

  const schedule = useMemo(() => routineScheduleOf(values.schedule), [values.schedule]);
  const preview = useQuery({
    ...routineSchedulePreviewQueryOptions(schedule),
    placeholderData: keepPreviousData,
  });
  const shownPreview = schedule && preview.data ? preview.data : null;

  const save = useMutation({
    mutationFn: async (settings: RoutineSettings): Promise<Routine> => {
      if (!routine) return host.routineCreate({ workspaceId: values.workspaceId, settings });
      const ref = { workspaceId: routine.workspaceId, routineId: routine.id };
      const saved = await host.routineUpdate({
        ...ref,
        changes: routineFormChanges(routine, settings, values.prompt !== initial.prompt),
      });
      return resumeErrors ? host.routineSetPaused({ ...ref, paused: false }) : saved;
    },
    onSuccess: onSaved,
    onError: (cause) => {
      const fields = refusedRoutineSetting(cause);
      setFailure({ fields: fields ?? {}, message: fields ? null : errorMessage(cause) });
    },
  });
  const scheduleProblem: RoutineFormErrors =
    shownPreview?.status === "invalid"
      ? { [`schedule.${shownPreview.field}`]: shownPreview.message }
      : {};

  return {
    values,
    change,
    ...choices,
    schedule: {
      preview: shownPreview?.status === "valid" ? shownPreview : null,
      error: schedule && preview.error ? errorMessage(preview.error) : null,
    },
    errors: {
      ...formErrors,
      ...scheduleProblem,
      ...failure.fields,
    } satisfies RoutineFormErrors,
    isSaving: save.isPending,
    saveError: failure.message,
    /** Null for a saved Routine, which keeps its workspace. */
    changeWorkspace: routine ? null : changeWorkspace,
    /** Starts the save, or returns the fields that stop it. */
    submit: (): RoutineFormErrors | null => {
      setIsChecked(true);
      const read = readRoutineForm(values, choices.defaults);
      if (!read.settings) return read.errors;
      save.mutate(read.settings);
      return null;
    },
  };
}

export type RoutineFormModel = ReturnType<typeof useRoutineForm>;
