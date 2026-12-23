import type { ToolRunCallLine } from "@openducktor/frontend-core/sessions/transcript/tool-runs";

/**
 * The state of the text of a call, which fades in when the state changes. As on desktop, only a
 * text that becomes ready fades in. A call that runs or ends keeps its text still.
 */
export const readLineTextState = (line: ToolRunCallLine): "waiting" | "ready" => {
  const ready = line.kind === "command" ? !line.isPreparing : line.summary.length > 0;
  return ready ? "ready" : "waiting";
};
