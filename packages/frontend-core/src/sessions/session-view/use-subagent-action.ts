import {
  REMOTE_SUBAGENTS_CAPABILITY,
  SUBAGENT_RESEND_WARNING,
  type RunnerWorkspaceRef,
  type SubagentRun,
} from "@openducktor/contracts";
import { canResendSubagentResult } from "@openducktor/core";
import { useHostClient } from "../../connection/client-connection-react";
import { useHostCapability } from "../../connection/use-host-capability";
import { useState } from "react";
import { deliveryProblemText, runDelivery } from "./subagent-run-details";
import { useSingleFlightMutation } from "../../lib/use-single-flight";

// A finished run with no outstanding delivery needs no mutation or host subscription.
export function subagentControls(
  scope: RunnerWorkspaceRef | undefined,
  run: SubagentRun | undefined,
  compact = false,
) {
  if (!run || !scope) return null;
  const resend = canResendSubagentResult(run);
  const stop = ["starting", "delivery_unknown", "active", "waiting", "unconfirmed"].includes(
    run.status,
  );
  const label = resend ? "Resend result" : stop ? "Stop subagent" : null;
  const correction = run.status === "failed" ? null : run.problem?.correction;
  const issue = compact ? [correction, deliveryProblemText(run)].filter(Boolean).join("\n") : null;
  if (!label && !issue) return null;
  return {
    run,
    scope,
    label,
    issue,
    resend,
    review: compact && resend ? runDelivery(run) : null,
    inlineStop: compact && stop && !resend && !issue,
  };
}

export type SubagentControls = NonNullable<ReturnType<typeof subagentControls>>;

export function useSubagentAction(controls: SubagentControls) {
  const { run, scope, resend, issue, review } = controls;
  const [expanded, setExpanded] = useState(false);
  const host = useHostClient();
  const supported = useHostCapability(REMOTE_SUBAGENTS_CAPABILITY);
  const mutation = useSingleFlightMutation({
    mutationFn: async () => {
      const target = { ...scope, subagentId: run.subagentId };
      if (resend) await host.subagentResultResend({ ...target, runId: run.runId });
      else await host.subagentStop(target);
    },
  });
  const label = supported ? controls.label : null;
  if (!label && !issue && !review) return null;
  return {
    label,
    issue,
    review,
    expanded: !review || expanded,
    toggle: () => setExpanded(!expanded),
    inlineStop: controls.inlineStop && !mutation.error,
    error: mutation.error?.message,
    warning: resend && label ? SUBAGENT_RESEND_WARNING : null,
    pending: mutation.isPending,
    submit: () => mutation.mutate(),
  };
}
