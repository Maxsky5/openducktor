import type { TransferProblem } from "@openducktor/contracts";
import { HostValidationError } from "../../effect/host-errors";

export const invalid = (message: string) => new HostValidationError({ message });
export const problem = (
  subject: string,
  cause: string,
  action = "Correct the problem and review the move again.",
): TransferProblem => ({ subject, cause, action });
