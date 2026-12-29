import { Cause } from "effect";
import { SessionOperationError } from "../../ports/session-operation-error";
import { readRunnerFailure } from "../runners/runner-failure";
import { z } from "zod";
import type { SessionOperationObservation } from "@openducktor/contracts";
import { HostResourceError, errorMessage } from "../../effect/host-errors";
import {
  AgentSessionAcceptanceUnknownError,
  AgentSessionBusyError,
  AgentSessionCommandAcceptedError,
  AgentSessionMessageAcceptedError,
  AgentSessionMessageRejectedError,
} from "../../ports/agent-session-send-error";
import { AgentSessionResumeError } from "../../ports/agent-session-resume-error";

const unavailableRuntimeStateSchema = z.object({
  state: z.enum(["stopping", "disabled", "removed"]),
});

export function recordSessionOperationFailure<E>(
  operation: {
    observation: SessionOperationObservation;
    preparation: Record<"model" | "reattach", SessionOperationObservation["nativeOutcome"]>;
  },
  cause: Cause.Cause<E>,
  deliveryOwnsSubmission: () => boolean | undefined,
) {
  const { kind } = operation.observation;
  const error = Cause.squash(cause);
  // A nested send shares its observation with the outer operation.
  const failure =
    error instanceof SessionOperationError && error.observation === operation.observation
      ? error.cause
      : error;
  if (failure instanceof AgentSessionMessageAcceptedError)
    operation.observation.acceptedInput = failure.failure.acceptedMessage;
  if (failure instanceof AgentSessionCommandAcceptedError)
    operation.observation.acceptedInput = failure.failure.acceptedCommand;
  if (operation.observation.acceptedInput) operation.observation.nativeOutcome = "accepted";
  else if (
    failure instanceof AgentSessionAcceptanceUnknownError ||
    readRunnerFailure(failure)?.kind === "outcome_unknown"
  )
    operation.observation.nativeOutcome = "uncertain";
  else if (failure instanceof AgentSessionMessageRejectedError)
    operation.observation.nativeOutcome = "refused";
  else if (failure instanceof AgentSessionResumeError && failure.nativeOutcome) {
    if (kind === "submission") {
      operation.preparation.reattach = failure.nativeOutcome;
      if (failure.nativeOutcome === "accepted") operation.observation.reattached = true;
    } else operation.observation.nativeOutcome = failure.nativeOutcome;
  }
  const preparationUnknown =
    operation.preparation.model === "uncertain" || operation.preparation.reattach === "uncertain";
  let stage: string = kind;
  if (operation.preparation.model === "uncertain") stage = "model";
  else if (
    operation.preparation.reattach === "uncertain" ||
    (failure instanceof AgentSessionResumeError && kind === "submission")
  )
    stage = "reattach";
  let code = "operation_failed";
  if (failure instanceof AgentSessionResumeError) code = failure.reason;
  else if (failure instanceof Error) code = failure.name;
  let nextAction = "Review the reported failure and current session state before continuing.";
  if (operation.observation.nativeOutcome === "uncertain" || preparationUnknown)
    nextAction =
      "Inspect the original native operation. Do not repeat it while acceptance is uncertain.";
  else if (failure instanceof AgentSessionResumeError) nextAction = failure.nextAction;
  const skipUnavailableReattach =
    kind === "reattach" &&
    operation.observation.nativeOutcome === "not_issued" &&
    failure instanceof HostResourceError &&
    failure.resource === "agent_runtime" &&
    unavailableRuntimeStateSchema.safeParse(failure.details).success;
  const deferred =
    failure instanceof AgentSessionBusyError &&
    !preparationUnknown &&
    operation.observation.nativeOutcome === "refused" &&
    deliveryOwnsSubmission();
  if (!skipUnavailableReattach && !deferred) {
    operation.observation.failure = {
      stage,
      code,
      message: errorMessage(failure),
      nextAction,
    };
  }
  return failure;
}
