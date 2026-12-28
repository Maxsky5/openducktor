import { agentModelFavoriteKey, resolveRuntimeProfileId } from "@openducktor/contracts";
import type { ModelPickerFavoriteState } from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { Button } from "@/components/ui/button";

export function SettingsRunnerFavorites({
  state,
  runnerName,
  disabled,
}: {
  state: ModelPickerFavoriteState;
  runnerName: string;
  disabled: boolean;
}) {
  const { favorites, mutationError, readError } = state;
  if (!favorites?.length && !readError && !mutationError) return null;
  return (
    <section className="grid min-w-0 gap-2 p-4">
      <h3 className="text-sm font-semibold">Favorite models on {runnerName}</h3>
      <p className="text-xs text-muted-foreground">
        These include saved favorites for unavailable profiles and models. Removing a favorite
        updates all clients.
      </p>
      {favorites?.map((model) => (
        <div
          key={agentModelFavoriteKey(model)}
          className="flex items-center justify-between gap-3 border-b border-border py-2"
        >
          <div className="grid min-w-0 gap-1 text-sm">
            <span className="break-all">{model.modelId}</span>
            <span className="break-all text-xs text-muted-foreground">
              {model.providerId} ·{" "}
              {resolveRuntimeProfileId(model.runtimeKind, model.runtimeProfileId)}
            </span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || !state.canMutate}
            onClick={() => state.toggleFavorite(model, [model])}
            aria-label={`Remove ${model.modelId} from favorites on ${runnerName}`}
          >
            Remove star
          </Button>
        </div>
      ))}
      {readError || mutationError ? (
        <p role="alert" className="text-sm text-destructive">
          {readError ?? mutationError}
          <Button
            type="button"
            variant="ghost"
            disabled={disabled || state.isMutationPending}
            onClick={readError ? state.retryRead : state.retryMutation}
          >
            Retry
          </Button>
        </p>
      ) : null}
    </section>
  );
}
