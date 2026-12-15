import type { SubagentRun } from "@openducktor/contracts";

export const hasActiveSubagentDelivery = ({ delivery }: SubagentRun): boolean =>
  delivery === "pending" || delivery === "sending" || delivery === "inbox";

export const canResendSubagentResult = ({ delivery }: SubagentRun): boolean =>
  delivery === "failed" || delivery === "unknown";
