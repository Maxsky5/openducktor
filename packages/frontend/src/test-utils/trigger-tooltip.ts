import { fireEvent, screen } from "@testing-library/react";

// Radix restores focus in a timer after a menu, popover, or dialog closes.
// Wait for the trigger's tooltip so its positioning update runs inside act.
export const waitForTriggerTooltip = async () => {
  await screen.findByRole("tooltip");
};

export const clickAndSettle = async (target: HTMLElement) => {
  fireEvent.click(target);
  await waitForTriggerTooltip();
};
