import { hasRepository } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { runnerUnavailable } from "@openducktor/frontend-core/connection/runner-selection";
import { RunnerPicker, RunnerStatus } from "@/components/features/runners/runner-picker";
import { RunnerSelector } from "@/components/features/runners/runner-selector";
import type { SettingsModalController } from "./use-settings-modal-controller";

/** Chooses the runner whose runtimes the page edits. */
export function SettingsMachine({ controller }: { controller: SettingsModalController }) {
  const { machine, chooseMachine, machineDirty, isSaving, isCheckingRuntimeExecutables } =
    controller;
  if (!machine.showRunner) return null;
  return (
    <RunnerSelector
      compact
      choice={machine}
      onSelect={chooseMachine}
      disabled={isSaving || isCheckingRuntimeExecutables}
      lockedReason={machineDirty ? "Save or cancel your changes to switch runners." : undefined}
    />
  );
}

type FileSourceProps = {
  controller: SettingsModalController;
  disabled: boolean;
};

function fileSourceHint({ selectedAccess, machineDirty, machine }: SettingsModalController) {
  if (selectedAccess) return null;
  if (machineDirty) return "Save or cancel your changes to read files on another computer.";
  if (!machine.runnerId && machine.options.length) return null;
  const { runner, reason } = machine;
  return runner?.status === "offline" && reason === runnerUnavailable(runner)
    ? "Reconnect to read files."
    : reason;
}

export function RepositoryFileSource({ controller, disabled }: FileSourceProps) {
  const { machine, selectedWorkspace, selectedAccess, machineDirty } = controller;
  if (!selectedWorkspace || machine.isPending) return null;
  const { runner } = machine;
  // Each runner serves No project.
  const runners = hasRepository(selectedWorkspace) ? selectedWorkspace.checkouts : machine.options;
  const multiple = runners.length > 1;
  if (selectedAccess && !multiple && runner?.kind === "embedded") return null;
  const showMenu = multiple && !machineDirty;
  const hint = fileSourceHint(controller);
  if (!showMenu && !selectedAccess && !hint) return null;
  return (
    <div className="mt-auto flex min-w-0 flex-wrap items-center gap-1 border-border text-xs text-muted-foreground lg:grid lg:border-t lg:pt-3">
      <span className="px-2 font-medium">Runner</span>
      {showMenu ? (
        <RunnerPicker
          choice={machine}
          label="Runner"
          disabled={disabled}
          showReason={false}
          onSelect={controller.chooseMachine}
          triggerClassName="h-8 border-transparent bg-transparent px-2 text-xs shadow-none"
        />
      ) : runner && selectedAccess ? (
        <RunnerStatus runner={runner} compact expanded className="px-2 py-1.5" />
      ) : null}
      {hint && (
        <p role="status" className="px-2 leading-relaxed">
          {hint}
        </p>
      )}
    </div>
  );
}
