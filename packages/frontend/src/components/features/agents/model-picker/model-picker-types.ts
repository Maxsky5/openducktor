import type { ShortcutActionId } from "@openducktor/contracts";
import type { SelectOption } from "@openducktor/frontend-core/lib/select-option";
import type {
  ModelPickerFavoriteState,
  ModelPickerItem,
  ModelPickerRuntime,
  ModelPickerSelectionPolicy,
  ModelPickerValue,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import type { SpeedControlModel } from "@openducktor/frontend-core/sessions/model-selection/use-speed-control";
import type { Ref } from "react";

export const MAX_EFFORT_SLIDER_STOPS = 7;

export type ModelPickerEffortOptions = {
  options: readonly SelectOption[];
  value: string | undefined;
  onSelect: (variant: string) => Promise<void> | void;
};

export type ModelPickerProfileOptions = {
  options: readonly SelectOption[];
  value: string | undefined;
  onSelect: (profileId: string) => void;
};

export type ModelPickerSpeedOptions = {
  control: SpeedControlModel | null;
};

export type ModelPickerOptionsPane = {
  /** The model that the options belong to. Set it when no value is selected, for an inherited model. */
  inheritedModel?: ModelPickerValue | null;
  effort: ModelPickerEffortOptions;
  profile?: ModelPickerProfileOptions | undefined;
  speed?: ModelPickerSpeedOptions | undefined;
};

export type ModelPickerProps = {
  /** The runner whose runtimes the picker shows. Null shows the selected runner. */
  runnerId: string | null;
  runtimes: readonly ModelPickerRuntime[];
  value: ModelPickerValue | null;
  favoriteState: ModelPickerFavoriteState;
  selectionPolicy: ModelPickerSelectionPolicy;
  options: ModelPickerOptionsPane;
  triggerVariant?: "composer" | "form";
  onValueChange: (value: ModelPickerValue) => void;
  getModelDisabledReason?: (item: ModelPickerItem) => string | null;
  triggerClassName?: string;
  triggerRef?: Ref<HTMLButtonElement>;
  shortcutId?: ShortcutActionId;
  placeholder?: string;
  /** The form trigger shows a skeleton until the names of the model and its options are ready. */
  isLoading?: boolean;
  onOpenChange?: (open: boolean) => void;
  popoverSide?: "top" | "bottom";
  popoverAvoidCollisions?: boolean;
};
