import { modelEffortLabel } from "@openducktor/frontend-core/sessions/model-selection/model-selection-options";

const EFFORT_LABELS = new Map([
  ["default", "Default"],
  ["none", "None"],
  ["minimal", "Minimal"],
  ["low", "Low"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "Extra high"],
  ["max", "Max"],
  ["ultra", "Ultra"],
  ["persistent", modelEffortLabel("persistent")],
]);
export const effortLabel = (effort: string) => EFFORT_LABELS.get(effort) ?? effort;
