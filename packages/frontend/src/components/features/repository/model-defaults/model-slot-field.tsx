import {
  SPEED_RESET_TO_STANDARD_DESCRIPTION,
  SPEED_RESET_TO_STANDARD_NOTICE,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-presentation";
import { useModelSlot } from "@openducktor/frontend-core/models/use-model-slot";
import type { ReactElement } from "react";
import { toast } from "sonner";
import {
  ModelPicker,
  type ModelPickerOptionsPane,
} from "@/components/features/agents/model-picker";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Selects the model of one default, with its effort, profile and speed. Without an own value, it
 * shows the model that the default inherits, and a change of its options saves an own value.
 */
export function ModelSlotField({
  isLoading,
  ...props
}: Omit<Parameters<typeof useModelSlot>[0], "onSpeedReset"> & {
  /** The catalog that names the model still loads, so its place shows in place of its ID. */
  isLoading: boolean;
}): ReactElement {
  const { sources, readOnly } = props;
  const slot = useModelSlot({
    ...props,
    onSpeedReset: () =>
      toast.info(SPEED_RESET_TO_STANDARD_NOTICE, {
        description: SPEED_RESET_TO_STANDARD_DESCRIPTION,
      }),
  });
  const { runtimes, value, controls, selectedValue, select, updateField, placeholder } = slot;
  const options: ModelPickerOptionsPane = {
    inheritedModel: controls.selectedPickerValue,
    effort: {
      options: controls.variantOptions,
      value: value.variant || undefined,
      onSelect: (variant) => updateField("variant", variant),
    },
  };
  if (slot.hasAllOptions) {
    options.profile = {
      options: controls.profileOptions,
      value: value.profileId || undefined,
      onSelect: (profileId) => updateField("profileId", profileId),
    };
    options.speed = { control: controls.speed };
  }
  if (isLoading)
    return (
      <div className="fade-in-late">
        <Skeleton role="status" aria-label="Loading the model" className="h-9 w-full" />
      </div>
    );
  return (
    <ModelPicker
      runnerId={sources.runnerId}
      triggerVariant="form"
      runtimes={runtimes}
      value={selectedValue}
      favoriteState={sources.favoriteState}
      options={options}
      selectionPolicy={
        readOnly
          ? { kind: "read_only", reason: "Settings are being saved or loaded." }
          : { kind: "editable" }
      }
      placeholder={placeholder}
      onValueChange={select}
    />
  );
}
