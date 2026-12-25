import { type ComponentProps, type ReactElement, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

/** A read that runs longer than this shows in the button. */
const REFRESH_SHOWS_AFTER_MS = 400;

/**
 * The main action of a confirmation. While it waits only for reads that run behind the shown
 * content, it refuses clicks and keeps its look, so a short read does not flash the button.
 */
export function ConfirmButton({
  disabled,
  isRefreshing,
  onClick,
  ...props
}: Omit<ComponentProps<typeof Button>, "asChild"> & { isRefreshing: boolean }): ReactElement {
  const isLate = useIsLate(isRefreshing);
  const keepsLook = isRefreshing && !isLate;
  return (
    <Button
      {...props}
      disabled={disabled && !keepsLook}
      aria-disabled={keepsLook || undefined}
      onClick={keepsLook ? (event) => event.preventDefault() : onClick}
    />
  );
}

function useIsLate(isRunning: boolean): boolean {
  const [isLate, setIsLate] = useState(false);
  if (!isRunning && isLate) setIsLate(false);
  useEffect(() => {
    if (!isRunning) return;
    const timer = setTimeout(() => setIsLate(true), REFRESH_SHOWS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [isRunning]);
  return isRunning && isLate;
}
