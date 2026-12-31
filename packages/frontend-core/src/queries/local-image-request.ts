import {
  RUNNER_TRANSFER_CAPABILITY,
  screenshotOfPath,
  type RunnerId,
} from "@openducktor/contracts";
import type { HostConnection } from "../connection/host-connection";

export function localImageRequest(host: HostConnection, runnerId: RunnerId, path: string) {
  const screenshot =
    host.hasCapability?.(RUNNER_TRANSFER_CAPABILITY) === false ? undefined : screenshotOfPath(path);
  return { runnerId, path, ...(screenshot && { screenshot }) };
}
