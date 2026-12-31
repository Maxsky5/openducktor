import { useMemo } from "react";
import { toast } from "sonner";
import { useHostConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { browserLinkSource } from "@openducktor/frontend-core/browser/browser-links";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import { useLocalRunner } from "./use-local-runner";
import { useShellPlatform } from "./shell-platform";

export function useBrowserLinkSource(
  runnerId: string | null | undefined,
  workspaceId: string | null | undefined,
) {
  const host = useHostConnection();
  const { portForwards, forwardServer } = useShellPlatform();
  const own = useLocalRunner()?.runnerId === runnerId;
  const runner = useRunners().data?.runners.find((item) => item.runnerId === runnerId);
  return useMemo(
    () =>
      runner && workspaceId
        ? browserLinkSource(
            host,
            runner,
            workspaceId,
            own,
            portForwards,
            forwardServer ?? "local",
            (message) => toast.info(message),
          )
        : undefined,
    [host, runner, workspaceId, own, portForwards, forwardServer],
  );
}
