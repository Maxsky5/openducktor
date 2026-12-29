import type { AppUpdateState } from "@openducktor/contracts";
import { RefreshCw } from "lucide-react";
import type { ReactElement } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAppUpdateState } from "@/state/app-updates/use-app-update-state";
import { appUpdateErrorPanelClassName, getAppUpdateStatusDisplay } from "./app-update-display";

export function SettingsAppUpdatesSection({ disabled }: { disabled: boolean }): ReactElement {
  const controller = useAppUpdateState();
  const { state } = controller;
  const display = state
    ? getAppUpdateStatusDisplay(state)
    : {
        badgeVariant: "secondary" as const,
        label: "Loading update status",
        description: "Loading update information.",
      };
  const isBusy =
    state === null || controller.actionInFlight !== null || state.status === "checking";
  return (
    <div className="rounded-md border border-border bg-card p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">Updates</h3>
            <Badge variant={display.badgeVariant}>{display.label}</Badge>
          </div>
          {display.description && (
            <p className="text-xs text-muted-foreground">{display.description}</p>
          )}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || isBusy || !canCheck(state)}
          onClick={() => {
            void controller.checkFromSettings();
          }}
        >
          <RefreshCw className={isBusy ? "animate-spin" : undefined} />
          Check for updates
        </Button>
      </div>

      {state && (
        <p className="mt-4 flex items-baseline gap-2 text-xs text-muted-foreground">
          Current version
          <span className="font-medium text-foreground">{state.currentVersion}</span>
        </p>
      )}
      {controller.commandError && (
        <p role="alert" className={`mt-3 ${appUpdateErrorPanelClassName}`}>
          {controller.commandError.message}
        </p>
      )}
    </div>
  );
}

function canCheck(state: AppUpdateState): boolean {
  if (state.status === "downloaded") return state.installRequested !== true;
  return state.status !== "disabled" && state.status !== "downloading";
}
