import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import { useBranchUpdateProblem } from "@openducktor/frontend-core/git/use-branch-auto-update";
import { useOnSessionViewHide } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { type ComponentProps, type ReactElement, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { BranchUpdateNotice, BranchUpdateProblemIcon } from "./branch-update-notice";

/** Warns beside the repository branch when its last automatic update did not move it. */
export function BranchAutoUpdateMark({
  workspaceId,
  runnerId,
  className,
  side,
  align,
  alignOffset,
}: RunnerWorkspaceRef & { className: string } & Pick<
    ComponentProps<typeof PopoverContent>,
    "side" | "align" | "alignOffset"
  >): ReactElement | null {
  const problem = useBranchUpdateProblem({ workspaceId, runnerId });
  // The popover stays mounted with the hidden view, so a switch closes it.
  const [isOpen, setOpen] = useState(false);
  useOnSessionViewHide(() => setOpen(false));
  if (!problem) return null;
  const label = `Automatic branch update: ${problem.outcome === "failed" ? "Failed" : "Not updated"}. Show details.`;
  return (
    <Popover open={isOpen} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn("size-7 shrink-0", className)}
          aria-label={label}
          title={label}
        >
          <BranchUpdateProblemIcon outcome={problem.outcome} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side={side}
        align={align}
        alignOffset={alignOffset}
        className="w-80 p-4"
        aria-label="Automatic branch update"
      >
        <BranchUpdateNotice checkout={{ workspaceId, runnerId }} problem={problem} />
      </PopoverContent>
    </Popover>
  );
}
