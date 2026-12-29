import {
  type AgentModelFavorite,
  type ModelProfileRef,
  modelProfileKey,
  RUNTIME_DESCRIPTORS_BY_KIND,
} from "@openducktor/contracts";
import {
  formatRuntimeProfileLabel,
  type RuntimeProfileDescriptorLike,
} from "@openducktor/frontend-core/lib/runtime-profile-labels";
import {
  buildModelPickerItems,
  modelPickerRuntimeProfileId,
  selectableModelPickerCatalog,
  type ModelPickerFavoriteState,
  type ModelPickerRuntime,
  type ModelPickerView,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { resolveModelPickerPresentation } from "@openducktor/frontend-core/sessions/model-selection/model-picker-presentation";
import { memo, useRef, useState } from "react";
import { useStableCallback } from "@/lib/use-stable-callback";
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ModelPickerRail } from "./model-picker-rail";
import {
  ModelPickerFavoriteNotice,
  ModelPickerIdentity,
  ModelFavoriteStar,
  ModelPickerResourceNotice,
} from "./model-picker-list";

const FavoriteOption = memo(function FavoriteOption({
  canMutate,
  toggleFavorite,
  saved,
  name,
  provider,
  profile,
  ...value
}: ModelProfileRef &
  Pick<ModelPickerFavoriteState, "canMutate" | "toggleFavorite"> & {
    saved?: AgentModelFavorite | undefined;
    name: string;
    provider: string;
    profile?: string | undefined;
  }) {
  const active = !!saved;
  const label = active ? `Remove ${name} from favorites` : `Add ${name} to favorites`;
  return (
    <CommandItem
      value={encodeURIComponent(modelProfileKey(value))}
      disabled={!canMutate}
      aria-label={label}
      aria-description={[profile, provider].filter(Boolean).join(" · ")}
      onSelect={() => toggleFavorite(value, saved ? [saved] : [])}
      className="min-h-11 gap-2.5 px-2.5"
    >
      <ModelPickerIdentity
        runtime={RUNTIME_DESCRIPTORS_BY_KIND[value.runtimeKind]}
        modelName={name}
        providerName={provider}
        profileLabel={profile}
      />
      <ModelFavoriteStar active={active} />
    </CommandItem>
  );
});

type PickerProps = {
  state: ModelPickerFavoriteState;
  runtimes: readonly ModelPickerRuntime[];
  profiles?: readonly RuntimeProfileDescriptorLike[];
  loading?: boolean;
};

function favoriteChoices({
  state,
  runtimes,
  view,
  searchQuery,
  loading,
}: PickerProps & {
  view: ModelPickerView | null;
  searchQuery: string;
}) {
  const first =
    runtimes.find((row) => selectableModelPickerCatalog(row.resource)?.models.length) ??
    runtimes[0];
  const activeView = view ?? (first ? modelPickerRuntimeProfileId(first) : "favorites");
  const scope = { runtimes, searchQuery, activeView, lockedRuntimeKind: null };
  const { visibleResources, emptyMessage } = resolveModelPickerPresentation({
    ...scope,
    favoriteState: state,
  });
  const items = buildModelPickerItems({
    ...scope,
    favorites: state.favorites,
    prioritizeFavorites: false,
  });
  const pending =
    loading || state.isLoading || visibleResources.some((row) => row.resource.status === "loading");
  // Keep the original star removable when a profile or its model is no longer available.
  const missing = [];
  if (!pending && activeView === "favorites" && !searchQuery.trim()) {
    const resolved = new Set(items.flatMap((item) => item.savedFavorites));
    for (const saved of state.favorites ?? []) {
      if (!resolved.has(saved)) missing.push(saved);
    }
  }

  const empty = pending || items.length || missing.length || state.readError ? null : emptyMessage;
  return { activeView, items, missing, visibleResources, empty, hasProfiles: !!first };
}

export function FavoriteModelPicker({ state, runtimes, profiles, loading = false }: PickerProps) {
  const [view, setView] = useState<ModelPickerView | null>(() =>
    state.favorites?.length ? "favorites" : null,
  );
  const search = useRef<HTMLInputElement>(null);
  const toggleFavorite = useStableCallback(state.toggleFavorite);
  const [searchQuery, setSearchQuery] = useState("");
  const { activeView, items, missing, visibleResources, empty, hasProfiles } = favoriteChoices({
    state,
    runtimes,
    view,
    searchQuery,
    loading,
  });
  return (
    <div className="flex max-h-80 min-h-0">
      {hasProfiles && (
        <TooltipProvider>
          <ModelPickerRail
            runtimes={runtimes}
            activeView={activeView}
            selectionPolicy={{ kind: "editable" }}
            onSelectView={(next) => {
              setView(next);
              setSearchQuery("");
              search.current?.focus();
            }}
          />
        </TooltipProvider>
      )}
      <Command
        label="Favorite models"
        shouldFilter={false}
        className="h-auto min-h-0 min-w-0 flex-1"
      >
        <CommandInput
          ref={search}
          visuallyHidden={!hasProfiles}
          placeholder="Search models"
          value={searchQuery}
          onValueChange={setSearchQuery}
        />
        <ModelPickerFavoriteNotice state={state} />
        <CommandList key={activeView} className="min-h-0 max-h-none p-1">
          {visibleResources.map((runtime) => (
            <ModelPickerResourceNotice
              runtime={runtime}
              key={modelPickerRuntimeProfileId(runtime)}
            />
          ))}
          {items.map((item) => (
            <FavoriteOption
              key={modelProfileKey(item.value)}
              {...item.value}
              canMutate={state.canMutate}
              toggleFavorite={toggleFavorite}
              saved={item.savedFavorites[0]}
              name={item.model.modelName}
              provider={item.model.providerName}
              profile={item.profileLabel}
            />
          ))}
          {missing.length > 0 && (
            <p className="px-2.5 py-2 text-xs font-medium text-muted-foreground">Unavailable</p>
          )}
          {missing.map((model) => {
            const profile = formatRuntimeProfileLabel({ ...model, profiles });
            return (
              <FavoriteOption
                key={modelProfileKey(model)}
                {...model}
                canMutate={state.canMutate}
                toggleFavorite={toggleFavorite}
                saved={model}
                name={model.modelId}
                provider={
                  model.providerId === model.runtimeKind
                    ? RUNTIME_DESCRIPTORS_BY_KIND[model.runtimeKind].label
                    : model.providerId
                }
                profile={profile.showProfileName ? profile.profileName : undefined}
              />
            );
          })}
          {empty && <p className="px-3 py-6 text-center text-sm text-muted-foreground">{empty}</p>}
        </CommandList>
      </Command>
    </div>
  );
}
