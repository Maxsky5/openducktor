import { LoaderCircle } from "lucide-react";
import type { ReactElement } from "react";
import { cn } from "@/lib/utils";

type SpinnerProps = {
  className?: string;
  iconClassName?: string;
  label?: string;
  role?: "img" | "status";
};

/**
 * A loading spinner wrapped in a composited block container so the browser rotates a GPU layer
 * instead of repainting the SVG path each frame.
 */
export function Spinner({
  className,
  iconClassName,
  label,
  role = "status",
}: SpinnerProps): ReactElement {
  return (
    <span
      role={label ? role : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : "true"}
      className={cn("odt-spinner inline-flex shrink-0 motion-safe:animate-spin", className)}
    >
      <LoaderCircle aria-hidden="true" className={cn("size-full", iconClassName)} />
    </span>
  );
}
