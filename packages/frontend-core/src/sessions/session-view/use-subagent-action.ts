import {
  REMOTE_SUBAGENTS_CAPABILITY,
  SUBAGENT_RESEND_WARNING,
  type RunnerWorkspaceRef,
  type SubagentRun,
} from "@openducktor/contracts";
import { canResendSubagentResult } from "@openducktor/core";
import { useHostClient } from "../../connection/client-connection-react";
import { useHostCapability } from "../../connection/use-host-capability";
import { useSingleFlightMutation } from "../../lib/use-single-flight";

type SubagentAction = {
  errors: string[];
  warning: string | null;
  label: string | null;
  pending: boolean;
  submit: () => void;
};

export function useSubagentAction(scope: RunnerWorkspaceRef, run: SubagentRun): SubagentAction {
  const host = useHostClient();
  const supported = useHostCapability(REMOTE_SUBAGENTS_CAPABILITY);
  const resend = canResendSubagentResult(run);
  const canStop = ["starting", "delivery_unknown", "active", "waiting", "unconfirmed"].includes(
    run.status,
  );
  const actionLabel = resend ? "Resend result" : "Stop subagent";
  const mutation = useSingleFlightMutation({
    mutationFn: async () => {
      const target = { ...scope, subagentId: run.subagentId };
      if (resend) await host.subagentResultResend({ ...target, runId: run.runId });
      else await host.subagentStop(target);
    },
  });
  const errors = run.problem && run.status !== "failed" ? [run.problem.correction] : [];
  if (run.deliveryProblem) {
    const { reason, correction } = run.deliveryProblem;
    errors.push(reason);
    if (!resend || correction !== SUBAGENT_RESEND_WARNING) errors.push(correction);
  }
  if (mutation.error) errors.push(mutation.error.message);
  return {
    errors,
    warning: resend ? SUBAGENT_RESEND_WARNING : null,
    label: supported && (resend || canStop) ? actionLabel : null,
    pending: mutation.isPending,
    submit: () => mutation.mutate(),
  };
}
