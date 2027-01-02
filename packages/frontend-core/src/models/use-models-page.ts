import {
  type ModelRef,
  RUNNER_MODEL_CHOICES_CAPABILITY,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RunnerId,
  type RunnerSummary,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { EMPTY_MODEL_SETTINGS, listModelDefaultUses, runnerCandidates } from "@openducktor/core";
import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listLabels } from "../lib/list-labels";
import { plural } from "../lib/plural";
import { useSharedValue } from "../lib/use-shared-value";
import {
  type ModelDefaultDraft,
  normalizeRepoAgentDefaultForSave,
} from "../lib/repo-agent-defaults";
import { useRunners } from "../queries/runners";
import { useWorkflowSettings } from "../queries/workflow-settings";
import { buildModelDefaultRows, type ModelDefaultRow, type ModelUse } from "./model-defaults";
import { buildModelList, exceptionCount, type ModelListRow } from "./model-list";
import { modelDefaultUseLabel, modelEditQuestion } from "./model-page-text";
import { useDefaultModelPickers } from "./use-default-model-pickers";
import { useModelSettings } from "./use-model-settings";
import { useModelSettingsEdits } from "./use-model-settings-edits";
import { useRepositoryModels } from "./use-repository-models";
import { type RunnerCatalogResource, useRunnerModelCatalogs } from "./use-runner-model-catalogs";

/** An older runner applies only a part of the choices. */
const updateNote = ({ displayName, status, capabilities }: RunnerSummary): string | null =>
  status === "online" && !capabilities.includes(RUNNER_MODEL_CHOICES_CAPABILITY)
    ? `Update OpenDucktor on ${displayName} to use all of these choices.`
    : null;

/** One message for the models of the view that did not load. */
const catalogFailure = (
  resources: readonly RunnerCatalogResource[],
  runnerName: (runnerId: RunnerId) => string,
) => {
  // A failed refresh keeps the models of the read before it.
  const failed = resources.filter(({ error, catalog }) => error && !catalog);
  if (!failed.length) return null;
  const names = failed.map(
    ({ runtimeKind, runnerId }) =>
      `${RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label} on ${runnerName(runnerId)}`,
  );
  const errors = new Set(failed.map(({ error }) => error));
  return {
    message: `Could not load the models of ${listLabels([...new Set(names)])}. ${[...errors].join(" ")}`,
    retry: () => void Promise.all(failed.map((resource) => resource.retry())),
  };
};

/** The other IDs of the models in the catalogs, because a saved default can use one. */
const aliasesOf = (rows: readonly ModelListRow[]) =>
  rows.flatMap(({ model, aliases }) => (aliases.length ? [{ model, modelIds: [...aliases] }] : []));

/**
 * The state of the Models page. It opens on all runners. A level is one runner, or null for all
 * runners, and each change saves at once.
 */
export function useModelsPage(workspaces: readonly WorkspaceRecord[]) {
  const state = useModelSettings();
  const settings = state.settings ?? EMPTY_MODEL_SETTINGS;
  const runnerList = useRunners();
  const runners = useMemo(
    () => runnerCandidates(runnerList.data?.runners ?? []),
    [runnerList.data],
  );
  const [selectedRunnerId, selectLevel] = useState<RunnerId | null>(null);
  // A runner that the user forgot has no level.
  const runner = runners.find((row) => row.runnerId === selectedRunnerId) ?? null;
  const runnerId = runner?.runnerId ?? null;

  const { resources, runtimes, pendingRunnerIds } = useRunnerModelCatalogs(runners, workspaces);
  const isPending =
    runnerId === null ? pendingRunnerIds.length > 0 : pendingRunnerIds.includes(runnerId);
  const repositories = useRepositoryModels(workspaces, runners);
  const workflows = useWorkflowSettings();
  const roles = useMemo(() => workflows.data?.roles ?? [], [workflows.data]);
  const names = useMemo(() => {
    const byId = new Map(runners.map((row) => [row.runnerId, row.displayName]));
    return { roles, runnerName: (id: RunnerId) => byId.get(id) ?? "another runner" };
  }, [roles, runners]);

  // Each part keeps its identity while its content stays the same, so one edit renders one row.
  const groups = useSharedValue(
    useMemo(
      () => buildModelList(settings, resources, runtimes, runnerId, isPending),
      [isPending, resources, runnerId, runtimes, settings],
    ),
  );
  const defaults = useSharedValue(
    useMemo(
      () =>
        buildModelDefaultRows({
          settings,
          runnerId,
          roles,
          catalogs: resources,
          runtimes,
          isPending,
        }),
      [isPending, resources, roles, runnerId, runtimes, settings],
    ),
  );
  const uses = useSharedValue(
    useMemo(
      () =>
        listModelDefaultUses(settings, runnerId, repositories).map((use): ModelUse => ({
          model: use.model,
          label: modelDefaultUseLabel(use, { ...names, runnerId }),
        })),
      [names, repositories, runnerId, settings],
    ),
  );
  const levels = useSharedValue(
    useMemo(
      () =>
        runners.map(({ runnerId: id, displayName, status }) => ({
          runnerId: id,
          displayName,
          status,
          exceptions: exceptionCount(settings, id),
        })),
      [runners, settings],
    ),
  );

  const { actions, question, failureMessages } = useModelSettingsEdits();
  const { submit } = actions;
  // The actions read the last level and list, so they keep one identity.
  const latest = useRef({ runnerId, groups });
  useLayoutEffect(() => {
    latest.current = { runnerId, groups };
  }, [groups, runnerId]);
  const edits = useMemo(() => {
    const change = (
      models: readonly ModelRef[],
      values: { enabled?: boolean; favorite?: boolean },
      rows: readonly ModelListRow[] = [],
    ) => {
      if (!models.length) return;
      const level = latest.current.runnerId;
      submit({
        edit: { type: "choices", runnerId: level, models: [...models], ...values },
        aliases: aliasesOf(rows),
      });
    };
    return {
      setEnabled: (rows: readonly ModelListRow[], enabled: boolean) =>
        change(
          rows.map((row) => row.model),
          { enabled },
          rows,
        ),
      /** Turns on the model of a default that is off. */
      turnOn: (model: ModelRef) => change([model], { enabled: true }),
      setFavorite: (model: ModelRef, favorite: boolean) => change([model], { favorite }),
      /** Saves the picked model of a default, or clears it with null. */
      setDefault: (
        { slot, label }: Pick<ModelDefaultRow, "slot" | "label">,
        draft: ModelDefaultDraft | null,
      ) => {
        const model = draft && normalizeRepoAgentDefaultForSave(label, draft);
        // A draft without a complete model is no choice yet.
        if (draft && !model) return;
        const level = latest.current.runnerId;
        submit({ edit: { type: "default", runnerId: level, slot, model: model ?? null } });
      },
      /** Removes the exceptions of the runner that the page shows. */
      resetExceptions: () => {
        const { runnerId: level, groups: shown } = latest.current;
        if (level === null) return;
        const rows = shown.flatMap((group) => group.rows.filter((row) => row.isException));
        submit({ edit: { type: "reset", runnerId: level }, aliases: aliasesOf(rows) });
      },
    };
  }, [submit]);
  const pickers = useDefaultModelPickers({
    // The pickers show no on/off choice while they are closed, so they follow in the background.
    settings: useDeferredValue(state.savedSettings) ?? EMPTY_MODEL_SETTINGS,
    runnerId,
    resources,
    roles,
    onFavorite: edits.setFavorite,
  });
  // The page can show another runner than the one of the edit, so the names come from every runner.
  const shownQuestion = useMemo(
    () =>
      question &&
      modelEditQuestion(
        question,
        buildModelList(settings, resources, runtimes, null).flatMap((group) => group.rows),
        names,
      ),
    [names, question, resources, runtimes, settings],
  );
  return {
    state,
    /** The runners, with the number of values that each one sets itself. */
    levels,
    runner,
    runnerId,
    runnerName: names.runnerName,
    /** Shows one runner, or all runners with null. */
    selectLevel,
    note: runner && updateNote(runner),
    groups,
    /** The runtimes of the view are not known yet, so the list has no group to show. */
    isLoadingModels: !groups.length && (runnerList.isPending || isPending),
    catalogFailure: catalogFailure(
      runnerId === null ? resources : resources.filter((entry) => entry.runnerId === runnerId),
      names.runnerName,
    ),
    defaults,
    uses,
    ...pickers,
    ...edits,
    /** The edit that breaks defaults and waits for the user. */
    question: shownQuestion,
    /** The edits that did not save. */
    failure: failureMessages.length
      ? {
          title:
            failureMessages.length === 1
              ? "A change was not saved"
              : `${plural(failureMessages.length, "change")} were not saved`,
          message: [...new Set(failureMessages)].join(" "),
        }
      : null,
    retryFailures: actions.retryFailures,
    confirmEdit: actions.confirm,
    cancelEdit: actions.cancel,
    checkAgain: actions.checkAgain,
  };
}

export type ModelsPage = ReturnType<typeof useModelsPage>;
