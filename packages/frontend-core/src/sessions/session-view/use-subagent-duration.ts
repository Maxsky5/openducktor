import { useEffect, useState } from "react";
import type { SubagentMeta } from "../messages/agent-chat-message-card-model.types";
import { formatAgentDuration } from "../transcript/format-agent-duration";
import { readSubagentDurationMs } from "./subagent-activity";

export function useSubagentDuration(meta: SubagentMeta): string | null {
  const start = meta.status === "running" ? meta.startedAtMs : undefined;
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (start === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      timer = setTimeout(tick, 1_000 - (Math.max(0, current - start) % 1_000));
    };
    timer = setTimeout(tick, 0);
    return () => clearTimeout(timer);
  }, [start]);

  if (start !== undefined) {
    const seconds = Math.max(0, Math.floor((now - start) / 1_000));
    return seconds < 60 ? `${seconds}s` : formatAgentDuration(seconds * 1_000);
  }
  const durationMs = readSubagentDurationMs(meta);
  return durationMs === null ? null : formatAgentDuration(durationMs);
}
