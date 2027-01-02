import type { ReactElement } from "react";

export function RoutineFieldError({
  id,
  message,
}: {
  id: string;
  message: string | null | undefined;
}): ReactElement | null {
  return message ? (
    <p id={`${id}-error`} role="alert" className="min-h-5 text-sm text-destructive wrap-anywhere">
      {message}
    </p>
  ) : null;
}
