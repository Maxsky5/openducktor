import { MINIMUM_LOADER_MS } from "@openducktor/frontend-core/lib/use-minimum-loader";
import { Loader2 } from "lucide-react";
import { type ComponentProps, type ReactElement, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useDialogOpen } from "@/components/ui/dialog-root";

/** A read that runs longer than this shows in the button. */
const REFRESH_SHOWS_AFTER_MS = 400;

/**
 * The main action of a dialog that can open with its content ready. It keeps its look and refuses
 * each activation:
 * - for the time that a loader would show after the opening, so the second click of a double click
 *   on the action that opened the dialog cannot confirm it;
 * - while the reads of the opening run behind the content. A long read shows in the button.
 */
function GuardedButton({
  disabled,
  isRefreshing,
  refreshingLabel,
  onClick,
  children,
  ...props
}: ConfirmButtonProps & { isRefreshing: boolean }): ReactElement {
  const isOpen = useDialogOpen("ConfirmButton", "Dialog");
  const isOpening = !useHasLasted(isOpen, MINIMUM_LOADER_MS);
  const isLongRefresh = useHasLasted(isRefreshing, REFRESH_SHOWS_AFTER_MS);
  const isShortRefresh = isRefreshing && !isLongRefresh;
  const refuses = isOpening || isShortRefresh;
  return (
    <Button
      {...props}
      disabled={disabled && !isShortRefresh}
      aria-disabled={refuses || undefined}
      onClick={refuses ? (event) => event.preventDefault() : onClick}
    >
      {isLongRefresh ? (
        <>
          <Loader2 className="animate-spin" data-icon="inline-start" />
          {refreshingLabel}
        </>
      ) : (
        children
      )}
    </Button>
  );
}

type ConfirmButtonProps = Omit<ComponentProps<typeof Button>, "asChild"> & {
  /**
   * Whether the reads of the opening run behind early content. Undefined for a dialog that never
   * shows a loader, which confirms at once.
   */
  isRefreshing: boolean | undefined;
  /** Names the reads, with the text of the loader of the dialog. */
  refreshingLabel: string;
};

/** The main action of a confirmation. */
export function ConfirmButton({
  isRefreshing,
  refreshingLabel,
  ...props
}: ConfirmButtonProps): ReactElement {
  if (isRefreshing === undefined) return <Button {...props} />;
  return <GuardedButton {...props} isRefreshing={isRefreshing} refreshingLabel={refreshingLabel} />;
}

/** Whether the state is on and stayed on for the time. */
function useHasLasted(isOn: boolean, ms: number): boolean {
  const [hasLasted, setHasLasted] = useState(false);
  if (!isOn && hasLasted) setHasLasted(false);
  useEffect(() => {
    if (!isOn) return;
    const timer = setTimeout(() => setHasLasted(true), ms);
    return () => clearTimeout(timer);
  }, [isOn, ms]);
  return isOn && hasLasted;
}
