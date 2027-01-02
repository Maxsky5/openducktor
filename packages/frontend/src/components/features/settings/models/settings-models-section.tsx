import type { WorkspaceRecord } from "@openducktor/contracts";
import { plural } from "@openducktor/frontend-core/lib/plural";
import { MODELS_UNSUPPORTED_TEXT } from "@openducktor/frontend-core/models/model-page-text";
import { type ModelsPage, useModelsPage } from "@openducktor/frontend-core/models/use-models-page";
import { Layers, RefreshCw, RotateCcw } from "lucide-react";
import { memo, type ReactElement } from "react";
import { RunnerIcon } from "@/components/features/runners/runner-owner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SettingsPicker } from "../settings-picker";
import { ModelDefaultsCard } from "./model-defaults-card";
import { ModelList } from "./model-list";
import { TurnOffModelsDialog } from "./turn-off-models-dialog";

const ALL_RUNNERS = "all";

const LevelPicker = memo(function LevelPicker({
  levels,
  runnerId,
  selectLevel,
  resetExceptions,
}: Pick<ModelsPage, "levels" | "runnerId" | "selectLevel" | "resetExceptions">) {
  const level = levels.find((row) => row.runnerId === runnerId);
  if (!levels.length) return null;
  return (
    <div className="flex max-w-full min-w-0 flex-auto flex-wrap items-center justify-end gap-2 @[40rem]:flex-none">
      {level?.exceptions ? (
        <Button type="button" size="sm" variant="ghost" onClick={resetExceptions}>
          <RotateCcw /> Reset {plural(level.exceptions, "exception")}
        </Button>
      ) : null}
      <div className="min-w-0 flex-auto @[40rem]:w-64 @[40rem]:flex-none">
        <SettingsPicker
          label="Runner"
          value={runnerId ?? ALL_RUNNERS}
          disabled={false}
          items={[
            { id: ALL_RUNNERS, label: "All runners", icon: <Layers className="size-4" /> },
            ...levels.map(({ runnerId: id, displayName, status, exceptions }) => ({
              id,
              label: displayName,
              icon: <RunnerIcon status={status} className="size-4" />,
              ...(exceptions > 0 && { description: plural(exceptions, "exception") }),
            })),
          ]}
          onChange={(id) => selectLevel(id === ALL_RUNNERS ? null : id)}
        />
      </div>
    </div>
  );
});

function PageProblem({
  message,
  action,
  onAction,
}: {
  message: string;
  action: string;
  onAction: () => void;
}): ReactElement {
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-wrap items-center gap-2 wrap-anywhere">
        {message}
        <Button type="button" size="sm" variant="outline" onClick={onAction}>
          <RefreshCw /> {action}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** The models of every runner. Each change saves at once, so the page has no draft. */
export function SettingsModelsSection({
  workspaces,
}: {
  workspaces: readonly WorkspaceRecord[];
}): ReactElement {
  const page = useModelsPage(workspaces);
  const { state, note, catalogFailure, failure, runnerId, runnerName, selectLevel } = page;
  if (!state.isSupported) return <p className="p-4 text-sm">{MODELS_UNSUPPORTED_TEXT}</p>;
  return (
    <div className="@container grid min-w-0 grid-cols-1 gap-5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <h3 className="text-sm font-semibold text-foreground">Models</h3>
        <LevelPicker
          levels={page.levels}
          runnerId={runnerId}
          selectLevel={selectLevel}
          resetExceptions={page.resetExceptions}
        />
      </div>
      {state.readError ? (
        <PageProblem message={state.readError} action="Retry" onAction={state.retryRead} />
      ) : null}
      {failure ? (
        <PageProblem
          message={`${failure.title}. ${failure.message}`}
          action="Save again"
          onAction={page.retryFailures}
        />
      ) : null}
      {catalogFailure ? (
        <PageProblem
          message={catalogFailure.message}
          action="Retry"
          onAction={catalogFailure.retry}
        />
      ) : null}
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
      <TurnOffModelsDialog
        question={page.question}
        onConfirm={page.confirmEdit}
        onCancel={page.cancelEdit}
        onCheckAgain={page.checkAgain}
      />
      {state.settings ? (
        <>
          <ModelDefaultsCard
            defaults={page.defaults}
            runnerId={runnerId}
            runnerName={runnerName}
            selectLevel={selectLevel}
            sources={page.sources}
            runtimeDefinitionsFor={page.runtimeDefinitionsFor}
            setDefault={page.setDefault}
            turnOn={page.turnOn}
          />
          <ModelList
            groups={page.groups}
            uses={page.uses}
            isLoading={page.isLoadingModels}
            runnerId={runnerId}
            runnerName={runnerName}
            selectLevel={selectLevel}
            setEnabled={page.setEnabled}
            setFavorite={page.setFavorite}
          />
        </>
      ) : null}
    </div>
  );
}
