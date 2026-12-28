import {
  runnerPickerHint,
  runnerUnavailable,
} from "@openducktor/frontend-core/connection/runner-selection";
import {
  RunnerPicker,
  RunnerTabs,
  RunnerStatus,
} from "@/components/features/runners/runner-picker";
import type { SettingsModalController } from "./use-settings-modal-controller";

export function SettingsMachine({ controller }: { controller: SettingsModalController }) {
  const { machine, chooseMachine, machineDirty, isSaving, isCheckingRuntimeExecutables } =
    controller;
  if (!machine.showRunner) return null;
  const hint = runnerPickerHint(machine.reason);
  return (
    <div className="grid min-w-0 shrink-0 gap-1.5 border-b border-border p-3">
      {machine.options.length > 1 ? (
        <RunnerTabs
          choice={machine}
          compact
          className="max-h-36 grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] overflow-y-auto"
          onSelect={chooseMachine}
          disabled={machineDirty || isSaving || isCheckingRuntimeExecutables}
        />
      ) : machine.runner ? (
        <RunnerStatus runner={machine.runner} expanded />
      ) : null}
      {hint && (
        <p role="status" className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {machineDirty && machine.options.length > 1 ? (
        <p className="text-xs text-muted-foreground">
          Save or cancel your changes to switch runners.
        </p>
      ) : null}
    </div>
  );
}

type FileSourceProps = {
  controller: SettingsModalController;
  disabled: boolean;
};

function fileSourceHint({ selectedCheckout, machineDirty, machine }: SettingsModalController) {
  if (selectedCheckout) return null;
  if (machineDirty) return "Save or cancel your changes to read files on another computer.";
  if (!machine.runnerId && machine.options.length) return null;
  const { runner, reason } = machine;
  return runner?.status === "offline" && reason === runnerUnavailable(runner)
    ? "Reconnect to read files."
    : reason;
}

export function RepositoryFileSource({ controller, disabled }: FileSourceProps) {
  const { machine, selectedWorkspace, selectedCheckout, machineDirty } = controller;
  if (!selectedWorkspace || machine.isPending) return null;
  const { runner } = machine;
  const multiple = selectedWorkspace.checkouts.length > 1;
  if (selectedCheckout && !multiple && runner?.kind === "embedded") return null;
  const showMenu = multiple && !machineDirty;
  const hint = fileSourceHint(controller);
  if (!showMenu && !selectedCheckout && !hint) return null;
  return (
    <div className="mt-auto flex min-w-0 flex-wrap items-center gap-1 border-border text-xs text-muted-foreground lg:grid lg:border-t lg:pt-3">
      <span className="px-2 font-medium">Repository files</span>
      {showMenu ? (
        <RunnerPicker
          choice={machine}
          label="Repository files runner"
          disabled={disabled}
          showReason={false}
          onSelect={controller.chooseMachine}
          triggerClassName="h-8 border-transparent bg-transparent px-2 text-xs shadow-none"
        />
      ) : runner && selectedCheckout ? (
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
