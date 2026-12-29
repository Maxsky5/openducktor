import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import type { ModelDefaultsPresentation } from "./model-defaults-model";

/** Removes a model choice. Workspace creation shows it only when there is a choice to remove. */
export function ClearModelButton({
  presentation,
  hasSelection,
  disabled,
  onClick,
}: {
  presentation: ModelDefaultsPresentation;
  hasSelection: boolean;
  disabled: boolean;
  onClick: () => void;
}): ReactElement | null {
  if (presentation === "creation" && !hasSelection) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="shrink-0 text-muted-foreground hover:text-foreground"
      disabled={disabled || !hasSelection}
      onClick={onClick}
    >
      Clear
    </Button>
  );
}
