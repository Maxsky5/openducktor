import { type OdtCaller, RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import { HostValidationError } from "../../effect/host-errors";

/** The error of a caller that is not a managed session that the host can use. */
export const unmanagedCaller = (caller: OdtCaller, reason: string) => {
  const label = RUNTIME_DESCRIPTORS_BY_KIND[caller.runtime].label;
  const session =
    "runtimeSessionId" in caller
      ? `session '${caller.runtimeSessionId}'`
      : `session with caller binding '${caller.callerBindingId}'`;
  const details = { operation: "managedCaller.resolve", ...caller };
  return new HostValidationError<typeof details>({
    field: "caller",
    message: `The ${label} ${session} ${reason}.`,
    details,
  });
};
