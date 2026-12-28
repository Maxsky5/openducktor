import type { ReactElement } from "react";
import { AgentTranscriptSeparator } from "./agent-transcript-separator";
import { formatTurnDurationLabel } from "@openducktor/frontend-core/sessions/transcript/format-agent-duration";

export function AgentTurnDurationSeparator({ durationMs }: { durationMs: number }): ReactElement {
  return <AgentTranscriptSeparator label={formatTurnDurationLabel(durationMs)} />;
}
