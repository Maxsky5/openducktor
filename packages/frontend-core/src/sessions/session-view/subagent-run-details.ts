import {
  type RuntimeProfileEntry,
  type SubagentRun,
  shortenModelMentions,
} from "@openducktor/contracts";

import { modelProfileName } from "../../lib/runtime-profile-labels";
import { markdownPreviewText } from "../../citations/markdown-citations";

const statuses = {
  starting: "Starting",
  delivery_unknown: "Delivery unknown",
  unconfirmed: "Activity unconfirmed",
  active: "Running",
  waiting: "Waiting",
  stopping: "Stopping",
  cancelled: "Cancelled",
  failed: "Failed",
  succeeded: "Completed",
} satisfies Record<SubagentRun["status"], string>;

const deliveryLabels = {
  pending: "Result pending",
  sending: "Sending result",
  inbox: "Awaiting receipt",
  delivered: "Result delivered",
  failed: "Delivery failed",
  unknown: "Delivery unknown",
  suppressed: "Parent stopped",
} satisfies Record<NonNullable<SubagentRun["delivery"]>, string>;

export const runStatus = (run?: SubagentRun) =>
  run ? statuses[run.status] : "History unavailable";

export function runWaiting(run: SubagentRun) {
  const reasons = run.pendingInput.map((input) =>
    [
      input.kind === "question" ? "Question" : "Approval",
      input.blocking ? "blocking" : "background",
      input.parentCanAnswer ? "you or the parent can answer" : "only you can answer",
    ].join(" · "),
  );
  if (run.waitingFor.includes("descendants")) reasons.push("Waiting for subagents");
  if (run.waitingFor.includes("result_delivery")) reasons.push("Waiting for results");
  if (run.waitingFor.includes("paused")) reasons.push("Paused");
  return reasons;
}

type RunFact = {
  label: "Profile" | "Requested" | "Reported" | "Waiting for" | "Delivery" | "Next step" | "Prompt";
  value: string;
};

export function runFacts(
  run: SubagentRun,
  profiles: readonly RuntimeProfileEntry[],
  prompt = run.promptPreview,
) {
  const { runtimeProfileId, runtimeKind, providerId, modelId, variant, speed } = run.model;
  const facts: RunFact[] = [
    { label: "Profile", value: modelProfileName(runtimeKind, runtimeProfileId, profiles) },
    {
      label: "Requested",
      value: [providerId, modelId, variant, speed].filter(Boolean).join(" · "),
    },
  ];
  if (run.executedModel) facts.push({ label: "Reported", value: run.executedModel });
  const waiting = runWaiting(run);
  if (waiting.length) facts.push({ label: "Waiting for", value: waiting.join("\n") });
  if (run.delivery) facts.push({ label: "Delivery", value: deliveryLabels[run.delivery] });
  if (run.status === "failed" && run.problem)
    facts.push({ label: "Next step", value: run.problem.correction });
  if (prompt) facts.push({ label: "Prompt", value: shortenModelMentions(prompt) });
  return facts;
}

const previews = new WeakMap<SubagentRun, string>();

export function runOutcome(run: SubagentRun) {
  if (run.problem) return run.problem.reason;
  if (run.status !== "succeeded") return null;
  if (!run.preview) return "Completed without a text reply";
  const cached = previews.get(run);
  if (cached !== undefined) return cached;
  const preview = shortenModelMentions(run.preview);
  // Image-only replies have no preview text. Keep the source in that case.
  const text = markdownPreviewText(preview) || preview;
  previews.set(run, text);
  return text;
}

export function managedDetail(run?: SubagentRun) {
  if (!run) return "History unavailable. Open the session to check its messages.";
  if (run.problem) return run.problem.reason;
  const waiting = runWaiting(run);
  if (waiting.length) return waiting.join(" · ");
  if (run.delivery && run.delivery !== "delivered") return deliveryLabels[run.delivery];
  return runOutcome(run) ?? runStatus(run);
}
