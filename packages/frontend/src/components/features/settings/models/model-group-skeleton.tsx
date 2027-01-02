import type { RuntimeKind } from "@openducktor/contracts";
import type { ReactElement } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { Skeleton } from "@/components/ui/skeleton";

/** The place of a provider whose models load, in the size of its closed row. */
export function ModelGroupSkeleton({
  label,
  runtimeKind,
}: {
  label?: string;
  /** Undefined while the runtimes are not known. */
  runtimeKind?: RuntimeKind;
}): ReactElement {
  return (
    <div
      role="status"
      aria-label={label ? `Loading ${label} models` : "Loading models"}
      className="fade-in-late border-border not-first:border-t"
    >
      <div aria-hidden className="flex h-11 items-center gap-2 pr-4 pl-10">
        {runtimeKind ? (
          <>
            <AgentRuntimeIcon runtimeKind={runtimeKind} />
            <span className="text-sm font-semibold">{label}</span>
          </>
        ) : (
          <Skeleton className="h-3 w-28" />
        )}
        <Skeleton className="ml-auto h-5 w-9 rounded-full" />
      </div>
    </div>
  );
}
