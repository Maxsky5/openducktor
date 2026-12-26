import { Loader2 } from "lucide-react";
import type { ComponentProps, ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { useHasLasted } from "@/lib/use-has-lasted";

/** A read that runs longer than this shows in the button. */
const REFRESH_SHOWS_AFTER_MS = 400;

/**
 * The main action of a confirmation. It keeps its look and refuses each activation while the reads of
 * the opening run behind the content. A long read shows in the button.
 */
export function ConfirmButton({
  disabled,
  isRefreshing,
  refreshingLabel,
  onClick,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "asChild"> & {
  isRefreshing: boolean;
  /** Names the reads, with the text of the loader of the dialog. */
  refreshingLabel: string;
}): ReactElement {
  const isLongRefresh = useHasLasted(isRefreshing, REFRESH_SHOWS_AFTER_MS);
  const isShortRefresh = isRefreshing && !isLongRefresh;
  return (
    <Button
      {...props}
      disabled={disabled && !isShortRefresh}
      aria-disabled={isShortRefresh || undefined}
      onClick={isShortRefresh ? (event) => event.preventDefault() : onClick}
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
