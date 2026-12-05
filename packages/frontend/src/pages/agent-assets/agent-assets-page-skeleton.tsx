import { AGENT_ASSET_RUNTIME_KINDS } from "@openducktor/contracts";
import { useHostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import type { ReactElement } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { AgentAssetTableSkeleton } from "./agent-asset-table-frame";

export function AgentAssetsPageSkeleton(): ReactElement {
  const runtimeStatus = useHostRuntimeStatusContext();
  const runtimes = AGENT_ASSET_RUNTIME_KINDS.filter(
    (runtimeKind) => runtimeStatus.statusByKind[runtimeKind]?.state !== "disabled",
  );
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col gap-4 p-4" aria-busy>
        <header className="electron-titlebar-safe-area flex flex-col gap-4">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="text-lg font-semibold">Agent assets</h2>
            <div className="flex h-5 items-center">
              <Skeleton className="h-3.5 w-full max-w-2xl" />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Skeleton className="h-9 w-80 rounded-lg" />
            <div className="flex min-w-0 flex-[1_1_22rem] items-center justify-end gap-2">
              <Skeleton className="h-9 min-w-0 flex-1 rounded-md" />
              <Skeleton className="size-9 rounded-md" />
              <Skeleton className="h-9 w-40 rounded-md" />
            </div>
          </div>
        </header>
        <div className="flex min-h-0 flex-1 flex-col">
          <AgentAssetTableSkeleton kind="mcp_server" runtimes={runtimes} loadingRuntimes={[]} />
        </div>
      </div>
    </div>
  );
}
