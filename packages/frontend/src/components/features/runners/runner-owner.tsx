import { useRunnerIdentity, type RunnerIdentity } from "@openducktor/frontend-core/queries/runners";
import type { TaskPlacement } from "@openducktor/frontend-core/connection/runner-selection";
import { Server, ServerCog, ServerOff, ShieldX } from "lucide-react";
import type { RunnerSummary } from "@openducktor/contracts";
import { cn } from "@/lib/utils";

// Each state has its own shape, so color is never the only signal.
const indicators = {
  online: { Icon: Server, dot: "bg-success-accent" },
  offline: { Icon: ServerOff, dot: "bg-warning-accent" },
  recovering: { Icon: ServerCog, dot: "bg-status-running" },
  revoked: { Icon: ShieldX, dot: "bg-destructive-accent" },
} satisfies Record<RunnerSummary["status"], { Icon: typeof Server; dot: string }>;
const unknown = { Icon: Server, dot: "bg-muted-foreground" };

export function RunnerIcon({
  status,
  className,
}: {
  status: RunnerSummary["status"] | undefined;
  className?: string;
}) {
  const { Icon, dot } = status ? indicators[status] : unknown;
  return (
    <span aria-hidden className={cn("relative inline-flex size-3.5 shrink-0", className)}>
      <Icon className="size-full" />
      <span className={cn("absolute -right-0.5 -top-0.5 size-1.5 rounded-full", dot)} />
    </span>
  );
}

export function RunnerName({
  identity,
  className,
  expanded = false,
}: {
  identity: RunnerIdentity;
  className?: string;
  expanded?: boolean;
}) {
  const { label, problem } = identity;
  return (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-1.5 text-xs text-muted-foreground",
        problem && "text-warning-muted",
        className,
      )}
      title={label}
    >
      <RunnerIcon status={identity.status} />
      <span className={expanded ? "wrap-anywhere" : "truncate"}>{label}</span>
    </span>
  );
}

export function RunnerOwner({
  runnerId,
  pending = false,
  expanded = false,
}: {
  runnerId: string;
  pending?: boolean;
  expanded?: boolean;
}) {
  const identity = useRunnerIdentity(runnerId, pending);
  return identity ? <RunnerName identity={identity} expanded={expanded} /> : null;
}

export function TaskRunnerOwner({ task }: { task: TaskPlacement }) {
  const id = task.runnerId ?? task.pendingRunnerId;
  return id ? <RunnerOwner runnerId={id} pending={Boolean(task.pendingRunnerId)} /> : null;
}
