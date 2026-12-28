import {
  matchesRuntimeProfileLock,
  modelPickerRuntimeProfileId,
  type ModelPickerRuntime,
  type ModelPickerSelectionPolicy,
  type ModelPickerView,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { formatHarnessAndProfileName } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import { Star } from "lucide-react";
import { type ReactElement, useId } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const runtimeDisplayLabel = (runtime: ModelPickerRuntime): string =>
  formatHarnessAndProfileName(runtime.descriptor.label, runtime.profileLabel);

const RuntimeRailButton = ({
  runtime,
  active,
  showLabels,
  disabledReason,
  onSelect,
}: {
  runtime: ModelPickerRuntime;
  active: boolean;
  showLabels: boolean;
  disabledReason: string | null;
  onSelect: () => void;
}): ReactElement => {
  const disabledReasonId = useId();
  const fullLabel = runtimeDisplayLabel(runtime);
  const shortLabel = runtime.profileLabel ?? runtime.descriptor.label;
  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size={showLabels ? "sm" : "icon"}
          variant={active ? "secondary" : "ghost"}
          className={cn(
            showLabels
              ? "h-8 w-full justify-start gap-2 px-2 text-xs font-medium"
              : "size-9 shrink-0",
            active && "ring-1 ring-ring",
            disabledReason && "cursor-not-allowed opacity-50",
          )}
          aria-label={`${fullLabel} runtime`}
          aria-pressed={active}
          aria-disabled={disabledReason !== null}
          aria-describedby={disabledReason ? disabledReasonId : undefined}
          onClick={disabledReason ? undefined : onSelect}
        >
          <AgentRuntimeIcon runtimeKind={runtime.descriptor.kind} className="shrink-0" />
          {showLabels ? <span className="min-w-0 truncate">{shortLabel}</span> : null}
        </Button>
      </TooltipTrigger>
      {disabledReason ? (
        <span id={disabledReasonId} className="sr-only">
          {disabledReason}
        </span>
      ) : null}
      <TooltipContent side="left">
        {disabledReason ? `${fullLabel}: ${disabledReason}` : fullLabel}
      </TooltipContent>
    </Tooltip>
  );
};

export function ModelPickerRail({
  runtimes,
  activeView,
  selectionPolicy,
  onSelectView,
}: {
  runtimes: readonly ModelPickerRuntime[];
  activeView: ModelPickerView;
  selectionPolicy: ModelPickerSelectionPolicy;
  onSelectView: (view: ModelPickerView) => void;
}): ReactElement {
  const favoritesDisabledReasonId = useId();
  const speedOnlyReason = selectionPolicy.kind === "speed_only" ? selectionPolicy.reason : null;
  const showLabels = runtimes.some((runtime) => Boolean(runtime.profileLabel));
  return (
    <div
      className={cn(
        "flex min-h-0 flex-col gap-1 overflow-y-auto border-r border-border bg-muted/40 p-2 ![scrollbar-gutter:auto]",
        showLabels ? "items-stretch" : "items-center",
      )}
    >
      <Tooltip disableHoverableContent>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size={showLabels ? "sm" : "icon"}
            variant={activeView === "favorites" ? "secondary" : "ghost"}
            className={cn(
              showLabels
                ? "h-8 w-full justify-start gap-2 px-2 text-xs font-medium"
                : "size-9 shrink-0",
              activeView === "favorites" && "ring-1 ring-ring",
              speedOnlyReason && "cursor-not-allowed opacity-50",
            )}
            aria-label="Favorite models"
            aria-pressed={activeView === "favorites"}
            aria-disabled={speedOnlyReason !== null}
            aria-describedby={speedOnlyReason ? favoritesDisabledReasonId : undefined}
            onClick={speedOnlyReason ? undefined : () => onSelectView("favorites")}
          >
            <Star aria-hidden="true" className="shrink-0" />
            {showLabels ? <span className="min-w-0 truncate">Favorites</span> : null}
          </Button>
        </TooltipTrigger>
        {speedOnlyReason ? (
          <span id={favoritesDisabledReasonId} className="sr-only">
            {speedOnlyReason}
          </span>
        ) : null}
        <TooltipContent side="top" sideOffset={4}>
          {speedOnlyReason ? `Favorites: ${speedOnlyReason}` : "Favorites"}
        </TooltipContent>
      </Tooltip>
      {runtimes.map((runtime) => {
        const profileId = modelPickerRuntimeProfileId(runtime);
        let policyDisabledReason: string | null = null;
        if (selectionPolicy.kind === "speed_only") {
          policyDisabledReason = selectionPolicy.reason;
        } else if (
          selectionPolicy.kind === "runtime_locked" &&
          !matchesRuntimeProfileLock(
            runtime,
            selectionPolicy.runtimeKind,
            selectionPolicy.runtimeProfileId,
          )
        ) {
          policyDisabledReason = selectionPolicy.reason;
        }
        return (
          <RuntimeRailButton
            key={profileId}
            runtime={runtime}
            active={activeView === profileId}
            showLabels={showLabels}
            disabledReason={policyDisabledReason}
            onSelect={() => onSelectView(profileId)}
          />
        );
      })}
    </div>
  );
}
