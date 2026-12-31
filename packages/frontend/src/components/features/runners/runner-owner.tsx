import { useRunnerIdentity, type RunnerIdentity } from "@openducktor/frontend-core/queries/runners";
import type { TaskPlacement } from "@openducktor/frontend-core/connection/runner-selection";
import { Server, ServerCog, ShieldX, Unplug } from "lucide-react";
import type { RunnerSummary } from "@openducktor/contracts";
import { cn } from "@/lib/utils";

// Each state has its own shape, so color is never the only signal.
const indicators = {
  online: { Icon: Server, dot: "bg-success-accent" },
  offline: { Icon: Unplug, dot: null },
  recovering: { Icon: ServerCog, dot: "bg-status-running" },
  revoked: { Icon: ShieldX, dot: "bg-destructive-accent" },
} satisfies Record<RunnerSummary["status"], { Icon: typeof Server; dot: string | null }>;
const attentionDots = { warning: "bg-warning-accent", critical: "bg-destructive-accent" };
const unknown = { Icon: Server, dot: "bg-muted-foreground" };

export function RunnerIcon({
  status,
  attention,
  className,
}: {
  status: RunnerSummary["status"] | undefined;
  /** Marks a connected runner that has a problem. */
  attention?: keyof typeof attentionDots | undefined;
  className?: string;
}) {
  const { Icon, dot: statusDot } = status ? indicators[status] : unknown;
  const dot = status === "online" && attention ? attentionDots[attention] : statusDot;
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex size-3.5 shrink-0",
        className,
        status === "offline" && "text-warning-accent",
      )}
    >
      <Icon className="size-full" />
      {dot ? (
        <span className={cn("absolute -right-0.5 -top-0.5 size-1.5 rounded-full", dot)} />
      ) : null}
    </span>
  );
}

/** The label of a runner beside its icon. The icon shows an offline state, so the text does not. */
export function RunnerLabel({ identity }: { identity: RunnerIdentity }) {
  const { label, shortLabel } = identity;
  if (label === shortLabel) return label;
  return (
    <>
      <span aria-hidden>{shortLabel}</span>
      <span className="sr-only">{label}</span>
    </>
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
      <span className={expanded ? "wrap-anywhere" : "truncate"}>
        <RunnerLabel identity={identity} />
      </span>
    </span>
  );
}

export function RunnerOwner({
  runnerId,
  task,
  expanded = false,
}: {
  runnerId: string;
  task?: TaskPlacement | null;
  expanded?: boolean;
}) {
  const identity = useRunnerIdentity(runnerId, task);
  return identity ? <RunnerName identity={identity} expanded={expanded} /> : null;
}

export function TaskRunnerOwner({ task }: { task: TaskPlacement }) {
  const id = task.runnerId ?? task.pendingRunnerId;
  return id ? <RunnerOwner runnerId={id} task={task} /> : null;
}
