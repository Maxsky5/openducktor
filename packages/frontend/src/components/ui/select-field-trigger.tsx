import { ChevronsUpDown } from "lucide-react";
import type { ComponentProps, ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The field that opens a select: the look of a text field, the value, and the up and down
 * chevrons. Use it as the `PopoverTrigger` child of a select.
 */
export function SelectFieldTrigger({
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "type" | "variant">): ReactElement {
  return (
    <Button
      type="button"
      variant="outline"
      className={cn(
        "h-9 w-full min-w-0 justify-between border-field-border bg-card px-3 font-normal text-foreground hover:bg-accent focus-visible:ring-0 focus-visible:border-ring disabled:bg-field-read-only",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
    </Button>
  );
}
