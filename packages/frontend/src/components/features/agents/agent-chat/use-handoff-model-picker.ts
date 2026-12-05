import { useState } from "react";
import { useHandoffModelSelection } from "@openducktor/frontend-core/sessions/send/runtime-handoff";
import type { AgentChatComposerModel } from "./agent-chat.types";

export const useHandoffModelPicker = (
  picker: AgentChatComposerModel["modelPicker"],
  handoff: AgentChatComposerModel["handoff"],
): AgentChatComposerModel["modelPicker"] => {
  const [open, setOpen] = useState(false);
  const identity = handoff?.enabled ? handoff.identity : null;
  const modelSelection = useHandoffModelSelection({
    repoPath: handoff?.repoPath ?? null,
    identity,
    runtimeProfileId: picker.value?.runtimeProfileId,
    open,
    sourceRuntimes: picker.runtimes,
    onSelectCurrentRuntime: picker.onValueChange,
  });
  if (!identity || handoff?.blocked) return picker;
  return {
    ...picker,
    value: modelSelection.handoffSelection?.model ?? picker.value,
    selectionPolicy: { kind: "editable" },
    runtimes: modelSelection.runtimes,
    onOpenChange: (next) => {
      setOpen(next);
      picker.onOpenChange?.(next);
    },
    onValueChange: modelSelection.selectValue,
  };
};
