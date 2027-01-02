import { useCallback, useMemo, useState } from "react";
import { useHandoffModelSelection } from "@openducktor/frontend-core/sessions/send/runtime-handoff";
import type { WorkspaceAccessRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import type { ComposerDelivery, ComposerModelControls } from "./agent-chat.types";

const EDITABLE_SELECTION = { kind: "editable" } as const;

export const useHandoffModelPicker = (
  picker: ComposerModelControls["modelPicker"],
  handoff: ComposerDelivery["handoff"],
  /** The workspace of the session on its runner. */
  checkout: WorkspaceAccessRef | null,
): ComposerModelControls["modelPicker"] => {
  const [open, setOpen] = useState(false);
  const identity = handoff?.enabled ? handoff.identity : null;
  const { handoffSelection, runtimes, selectValue } = useHandoffModelSelection({
    checkout,
    identity,
    runtimeProfileId: picker.value?.runtimeProfileId,
    open,
    sourceRuntimes: picker.runtimes,
    onSelectCurrentRuntime: picker.onValueChange,
  });
  const pickerOnOpenChange = picker.onOpenChange;
  const onOpenChange = useCallback(
    (next: boolean) => {
      setOpen(next);
      pickerOnOpenChange?.(next);
    },
    [pickerOnOpenChange],
  );
  const handoffPicker = useMemo(
    () => ({
      ...picker,
      value: handoffSelection?.model ?? picker.value,
      selectionPolicy: EDITABLE_SELECTION,
      runtimes,
      onOpenChange,
      onValueChange: selectValue,
    }),
    [handoffSelection, onOpenChange, picker, runtimes, selectValue],
  );
  return !identity || handoff?.blocked ? picker : handoffPicker;
};
