import { cn } from "@/lib/utils";

/** The ID and the error state of an input. Its error text has the ID `<id>-error`. */
export const routineFieldProps = (id: string, error: string | undefined, className?: string) => ({
  id,
  "aria-invalid": error !== undefined,
  "aria-describedby": error === undefined ? undefined : `${id}-error`,
  className: cn("aria-[invalid=true]:border-destructive", className),
});
