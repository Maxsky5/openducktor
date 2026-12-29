import { LoaderCircle, RotateCcw, Sparkles } from "lucide-react";
import { memo, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { GitConflictActionsModel } from "@openducktor/frontend-core/git/conflicts/git-conflict-actions-model";

type GitConflictActionsProps = {
  actions: GitConflictActionsModel;
  abortTestId: string;
  askBuilderTestId: string;
  size?: "default" | "sm" | "lg" | "icon";
  /** Puts the buttons on more rows when they do not fit. */
  wrap?: boolean;
};

export const GitConflictActions = memo(function GitConflictActions({
  actions,
  abortTestId,
  askBuilderTestId,
  size = "sm",
  wrap = false,
}: GitConflictActionsProps): ReactElement {
  return (
    <div className="flex min-w-0 max-w-full flex-col items-end gap-2">
      <div className={cn("flex min-w-0 max-w-full items-center gap-2", wrap && "flex-wrap")}>
        <Button
          type="button"
          variant="outline"
          size={size}
          onClick={actions.abort.onClick}
          disabled={actions.abort.isDisabled}
          data-testid={abortTestId}
        >
          {actions.abort.isPending ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <RotateCcw className="size-4" />
          )}
          {actions.abort.label}
        </Button>
        {actions.help ? (
          <Button
            type="button"
            size={size}
            onClick={actions.help.onClick}
            disabled={actions.help.isDisabled}
            data-testid={askBuilderTestId}
          >
            {actions.help.isPending ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <Sparkles className="size-4" />
            )}
            {actions.help.label}
          </Button>
        ) : null}
      </div>
      {actions.help?.blockedReason ? (
        <p role="status" className="max-w-sm text-sm text-muted-foreground">
          {actions.help.blockedReason}
        </p>
      ) : null}
    </div>
  );
});
