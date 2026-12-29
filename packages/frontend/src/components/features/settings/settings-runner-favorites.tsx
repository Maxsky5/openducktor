import { type RunnerSummary } from "@openducktor/contracts";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  catalogCheckout,
  type WorkspaceCheckoutRef,
} from "@openducktor/frontend-core/workspaces/workspace-runner";
import {
  buildModelPickerRuntimesFromCatalogs,
  type ModelPickerFavoriteState,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { useAgentModelFavorites } from "@openducktor/frontend-core/sessions/model-selection/use-agent-model-favorites";
import { ChevronDown, Star } from "lucide-react";
import { FavoriteModelPicker } from "@/components/features/agents/model-picker/favorite-model-picker";
import { useWorkspaceModelCatalogs } from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { RunnerRepositorySettings } from "./settings-runner-repositories";

function RunnerModels({
  checkout,
  state,
}: {
  checkout: WorkspaceCheckoutRef;
  state: ModelPickerFavoriteState;
}) {
  const { runtime, resources, runtimeProfiles, hostProfiles } = useWorkspaceModelCatalogs(checkout);
  const runtimes = buildModelPickerRuntimesFromCatalogs({
    runtimeDefinitions: runtime.availableRuntimeDefinitions,
    profiles: hostProfiles,
    profileTargets: runtimeProfiles,
    resources,
  });
  const error = runtime.runtimeDefinitionsError ?? runtime.runtimeSettingsError;
  return (
    <>
      {error && (
        <p role="alert" className="p-3 text-sm text-destructive">
          {error}
        </p>
      )}
      <FavoriteModelPicker
        state={state}
        runtimes={runtimes}
        profiles={hostProfiles}
        loading={runtime.isLoadingRuntimeDefinitions || runtime.isLoadingRuntimeSettings}
      />
    </>
  );
}

export function SettingsRunnerFavorites({
  runner,
  settings,
}: {
  runner: RunnerSummary;
  settings: RunnerRepositorySettings;
}) {
  const client = useHostClient();
  const state = useAgentModelFavorites({
    runnerId: runner.runnerId,
    saveAgentModelFavorites: (edit) => client.workspaceUpdateAgentModelFavorites(edit),
  });
  const checkout =
    runner.status === "online" &&
    catalogCheckout(
      runner.runnerId,
      settings.workspaces,
      settings.workspaces.find((row) => row.isActive) ?? null,
    );
  const count = state.favorites?.length ?? 0;
  if (!checkout && !count && !state.isMutationPending && !state.readError && !state.mutationError)
    return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={settings.saving}
          className="@max-[25rem]:order-last @max-[25rem]:h-12 @max-[25rem]:w-full @max-[25rem]:justify-start @max-[25rem]:gap-3 @max-[25rem]:rounded-xl @max-[25rem]:px-4 @max-[25rem]:text-sm"
        >
          <Star />
          <span className="@max-[25rem]:mr-auto">Favorite models</span>
          {count > 0 && (
            <span className="rounded-full bg-secondary px-1.5 text-xs tabular-nums text-secondary-foreground">
              {count}
            </span>
          )}
          <ChevronDown className="hidden text-muted-foreground @max-[25rem]:block" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement)
            event.currentTarget.querySelector("input")?.focus();
        }}
        aria-label="Favorite models"
        className="@container flex w-[min(32rem,calc(100vw-2rem),var(--radix-popover-content-available-width))] max-h-[var(--radix-popover-content-available-height)] flex-col overflow-hidden p-0"
      >
        {checkout ? (
          <RunnerModels checkout={checkout} state={state} />
        ) : (
          <FavoriteModelPicker runtimes={[]} state={state} />
        )}
      </PopoverContent>
    </Popover>
  );
}
