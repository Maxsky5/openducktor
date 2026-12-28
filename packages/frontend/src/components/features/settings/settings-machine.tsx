import { RunnerPicker } from "@/components/features/runners/runner-picker";
import type { SettingsModalController } from "./use-settings-modal-controller";

export function SettingsMachine({ controller }: { controller: SettingsModalController }) {
  const { machine, chooseMachine, machineDirty, isSaving, isCheckingRuntimeExecutables } =
    controller;
  return (
    <div className="grid gap-1.5 border-b border-border p-4">
      <RunnerPicker
        choice={machine}
        onSelect={chooseMachine}
        disabled={machineDirty || isSaving || isCheckingRuntimeExecutables}
        className="max-w-sm"
      />
      {machineDirty && machine.options.length > 1 ? (
        <p className="text-xs text-muted-foreground">
          Save or cancel the edits on this runner before you select another one.
        </p>
      ) : null}
    </div>
  );
}
