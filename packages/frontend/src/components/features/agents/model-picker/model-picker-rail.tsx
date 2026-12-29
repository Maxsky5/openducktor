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

const RailButton = ({
  icon,
  label,
  ariaLabel,
  tooltipLabel,
  favorites = false,
  active,
  showLabels,
  disabledReason,
  onSelect,
}: {
  icon: ReactElement;
  label: string;
  ariaLabel: string;
  tooltipLabel: string;
  favorites?: boolean;
  active: boolean;
  showLabels: boolean;
  disabledReason: string | null;
  onSelect: () => void;
}): ReactElement => {
  const disabledReasonId = useId();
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
          aria-label={ariaLabel}
          aria-pressed={active}
          aria-disabled={disabledReason !== null}
          aria-describedby={disabledReason ? disabledReasonId : undefined}
          onClick={disabledReason ? undefined : onSelect}
        >
          {icon}
          {showLabels ? <span className="min-w-0 truncate">{label}</span> : null}
        </Button>
      </TooltipTrigger>
      {disabledReason ? (
        <span id={disabledReasonId} className="sr-only">
          {disabledReason}
        </span>
      ) : null}
      <TooltipContent side={favorites ? "top" : "left"} sideOffset={favorites ? 4 : undefined}>
        {disabledReason ? `${tooltipLabel}: ${disabledReason}` : tooltipLabel}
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
  const speedOnlyReason = selectionPolicy.kind === "speed_only" ? selectionPolicy.reason : null;
  const showLabels = runtimes.some((runtime) => Boolean(runtime.profileLabel));
  return (
    <div
      className={cn(
        "flex min-h-0 flex-col gap-1 overflow-y-auto border-r border-border bg-muted/40 p-2 ![scrollbar-gutter:auto]",
        showLabels ? "items-stretch" : "items-center",
      )}
    >
      <RailButton
        icon={<Star aria-hidden="true" className="shrink-0" />}
        favorites
        label="Favorites"
        ariaLabel="Favorite models"
        tooltipLabel="Favorites"
        active={activeView === "favorites"}
        showLabels={showLabels}
        disabledReason={speedOnlyReason}
        onSelect={() => onSelectView("favorites")}
      />
      {runtimes.map((runtime) => {
        const profileId = modelPickerRuntimeProfileId(runtime);
        const fullLabel = formatHarnessAndProfileName(
          runtime.descriptor.label,
          runtime.profileLabel,
        );
        let policyDisabledReason = speedOnlyReason;
        if (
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
          <RailButton
            key={profileId}
            icon={<AgentRuntimeIcon runtimeKind={runtime.descriptor.kind} className="shrink-0" />}
            label={runtime.profileLabel ?? runtime.descriptor.label}
            ariaLabel={`${fullLabel} runtime`}
            tooltipLabel={fullLabel}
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
