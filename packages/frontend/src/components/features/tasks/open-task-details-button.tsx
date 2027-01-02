import { ArrowUpRightFromSquare } from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";

type OpenTaskDetailsButtonProps = {
  onClick: () => void;
  /** What the button opens, for its tooltip and its accessible name. */
  label?: string;
};

export function OpenTaskDetailsButton({
  onClick,
  label = "Open task details",
}: OpenTaskDetailsButtonProps): ReactElement {
  return (
    <Button
      type="button"
      variant="ghost"
      className="h-auto shrink-0 gap-1 rounded-md border border-transparent px-1.5 py-0 text-[11px] font-normal text-muted-foreground transition hover:border-border hover:bg-muted hover:text-muted-foreground"
      title={label}
      aria-label={label}
      onClick={onClick}
    >
      <ArrowUpRightFromSquare className="size-3" />
      Open
    </Button>
  );
}
