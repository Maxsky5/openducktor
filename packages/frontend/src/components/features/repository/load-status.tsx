import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

export function LoadingStatus({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Spinner className="size-4" /> {children}
    </p>
  );
}

/** A failed read with its retry. `children` adds an action beside it. */
export function LoadFailure({
  message,
  retrying,
  onRetry,
  children,
}: {
  message: string;
  retrying: boolean;
  onRetry: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="grid justify-items-start gap-3">
      <Alert variant="destructive" className="wrap-anywhere">
        {message}
      </Alert>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={retrying} onClick={onRetry}>
          {retrying ? <Spinner className="size-4" /> : <RefreshCw />} Retry
        </Button>
        {children}
      </div>
    </div>
  );
}
