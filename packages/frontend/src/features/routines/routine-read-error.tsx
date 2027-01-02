import { RotateCw } from "lucide-react";
import type { ReactElement } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Why a read of Routines failed, with Retry. */
export function RoutineReadError({
  message,
  isRetrying,
  onRetry,
}: {
  message: string;
  isRetrying: boolean;
  onRetry: () => void;
}): ReactElement {
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-1 items-center justify-between gap-3">
        <span className="wrap-anywhere">{message}</span>
        <Button type="button" size="sm" variant="outline" disabled={isRetrying} onClick={onRetry}>
          <RotateCw
            data-icon="inline-start"
            className={cn(isRetrying && "animate-spin")}
            aria-hidden="true"
          />
          Retry
        </Button>
      </AlertDescription>
    </Alert>
  );
}
