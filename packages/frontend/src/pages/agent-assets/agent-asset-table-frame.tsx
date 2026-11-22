import type { AgentAssetKind, RuntimeKind } from "@openducktor/contracts";
import { Loader2 } from "lucide-react";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { runtimeLabel } from "./agent-asset-labels";

export const GRID = "grid gap-x-3";

export const gridColumns = (runtimes: readonly RuntimeKind[]): CSSProperties => ({
  gridTemplateColumns: `minmax(10rem, 3fr) repeat(${runtimes.length}, minmax(3.5rem, 1fr))`,
});

export function TableHeader({
  runtimes,
  loadingRuntimes = [],
}: {
  runtimes: readonly RuntimeKind[];
  loadingRuntimes?: readonly RuntimeKind[];
}): ReactElement {
  const loading = new Set(loadingRuntimes);
  return (
    <div
      style={gridColumns(runtimes)}
      className={cn(
        GRID,
        "sticky top-0 z-10 h-10 items-center rounded-t-lg border-b border-border bg-muted px-3 text-xs font-medium text-muted-foreground",
      )}
    >
      <span className="pl-6">Name</span>
      {runtimes.map((runtimeKind) => (
        <span
          key={runtimeKind}
          className="@container flex min-w-0 items-center gap-1.5"
          title={runtimeLabel(runtimeKind)}
        >
          <AgentRuntimeIcon runtimeKind={runtimeKind} className="size-3.5 shrink-0" />
          <span className="sr-only @[5rem]:not-sr-only @[5rem]:truncate">
            {runtimeLabel(runtimeKind)}
          </span>
          {loading.has(runtimeKind) ? (
            <Loader2
              className="size-3 animate-spin"
              aria-label={`Loading the assets of ${runtimeLabel(runtimeKind)}`}
            />
          ) : null}
        </span>
      ))}
    </div>
  );
}

export function TableFrame({
  busy = false,
  children,
}: {
  busy?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      className="max-h-full overflow-auto rounded-lg border border-border bg-card bg-[linear-gradient(var(--muted),var(--muted))] bg-[length:100%_2.5rem] bg-no-repeat"
      aria-busy={busy || undefined}
    >
      {children}
    </div>
  );
}

export function AgentAssetTableSkeleton({
  kind,
  runtimes,
  loadingRuntimes,
}: {
  kind: AgentAssetKind;
  runtimes: readonly RuntimeKind[];
  loadingRuntimes: readonly RuntimeKind[];
}): ReactElement {
  return (
    <TableFrame busy>
      <TableHeader runtimes={runtimes} loadingRuntimes={loadingRuntimes} />
      {[0, 1, 2, 3, 4, 5].map((index) => (
        <div
          key={index}
          style={gridColumns(runtimes)}
          className={cn(GRID, "items-center border-b border-border px-3 py-2 last:border-b-0")}
        >
          <div className="flex min-h-8 min-w-0 items-center pl-6">
            <Skeleton className="h-4 w-36 max-w-full" />
          </div>
          {runtimes.map((runtimeKind) => (
            <div key={runtimeKind} className="flex min-h-8 items-center">
              <Skeleton className="h-5 w-9 rounded-full" />
            </div>
          ))}
          {kind === "mcp_server" ? null : (
            <div className="col-span-full -mt-1 flex h-5 items-center pl-6">
              <Skeleton className="h-3 w-56 max-w-full" />
            </div>
          )}
        </div>
      ))}
    </TableFrame>
  );
}
