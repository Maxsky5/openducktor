import { readMessageTimeLabel } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-kind";
import { getToolDuration } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import type {
  SessionToolLine,
  SessionToolTarget,
} from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import { formatAgentDuration } from "@openducktor/frontend-core/sessions/transcript/format-agent-duration";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { Reply, Send } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { SessionToolStatusIcon } from "./agent-chat-session-tool-status";
import { SessionToolTargetChip } from "./agent-chat-session-tool-target";
import { useToolDetailsRow } from "./agent-chat-tool-details-store";
import { ToolRunningBars } from "./agent-chat-tool-message-timing";
import { TOOL_ROW_HOVER, TOOL_ROW_SELECTED } from "./agent-chat-tool-row-states";

/** One session tool call of an exchange: its message, its tool meta, and its line. */
export type AgentExchangeCall = {
  message: AgentChatMessage;
  meta: ToolMeta;
  line: SessionToolLine;
};

/** The first line of a Markdown text with its marks removed, for a one-line preview. */
const previewLine = (text: string): string =>
  (text.split("\n").find((line) => line.trim().length > 0) ?? "")
    .replace(/^\s*(?:[#>*-]+\s*)+/, "")
    .replace(/[`*_]/g, "")
    .trim();

/** The other session, as the chip that the other session tool lines show. A press opens it. */
const SessionName = ({ target }: { target: SessionToolTarget | null }): ReactElement =>
  target ? (
    <SessionToolTargetChip target={target} />
  ) : (
    <span className="min-w-0 truncate">another session</span>
  );

/**
 * A message that this agent sends to the agent of another session and the wait for its reply. Each
 * call is one sentence on one line, as the other tool lines: "Message to <session>" with the start
 * of the message, then "Waiting for <session> to reply" or "<session> replied" with the start of
 * the reply. As on the other tool lines, a press shows the call in the tool details. The chip of
 * the session opens it.
 */
export function SessionExchange({
  send,
  wait,
}: {
  send: AgentExchangeCall | null;
  wait: AgentExchangeCall | null;
}): ReactElement {
  const target = (send ?? wait)?.line.target ?? null;
  const sentText = send?.line.message?.text ?? null;
  return (
    <div data-testid="agent-exchange" className="my-0.5 flex flex-col">
      {send && sentText ? (
        <ExchangeLine
          kind="sent"
          messageId={send.message.id}
          label="Message details"
          icon={<Send aria-hidden="true" className="size-3.5" />}
          sentence={
            <>
              <span className="shrink-0">Message to</span>
              <SessionName target={target} />
            </>
          }
          preview={previewLine(sentText)}
          end={
            <>
              {send.line.status ? <SessionToolStatusIcon status={send.line.status} /> : null}
              <span>{readMessageTimeLabel(send.message)}</span>
            </>
          }
        />
      ) : null}
      {wait ? <WaitLine call={wait} target={target} /> : null}
    </div>
  );
}

/** The line of the wait: running, the reply, or why no reply came. */
const WaitLine = ({
  call,
  target,
}: {
  call: AgentExchangeCall;
  target: SessionToolTarget | null;
}): ReactElement => {
  const { line, meta, message } = call;
  const time = <span>{readMessageTimeLabel(message)}</span>;
  if (line.isRunning) {
    return (
      <ExchangeLine
        kind="reply"
        messageId={message.id}
        label="Wait details"
        icon={<ToolRunningBars label="Waiting for a reply" />}
        sentence={
          <>
            <span className="shrink-0">Waiting for</span>
            <SessionName target={target} />
            <span className="shrink-0">to reply</span>
          </>
        }
        preview=""
        end={time}
      />
    );
  }
  if (line.message) {
    const durationMs = getToolDuration(meta, message.timestamp);
    return (
      <ExchangeLine
        kind="reply"
        messageId={message.id}
        label="Reply details"
        icon={<Reply aria-hidden="true" className="size-3.5" />}
        sentence={
          <>
            <SessionName target={target} />
            <span className="shrink-0">replied</span>
          </>
        }
        preview={previewLine(line.message.text)}
        end={
          <>
            {durationMs === null ? null : (
              <span title="Time to reply">{formatAgentDuration(durationMs)}</span>
            )}
            {time}
          </>
        }
      />
    );
  }
  return (
    <ExchangeLine
      kind="reply"
      messageId={message.id}
      label="Wait details"
      icon={line.status ? <SessionToolStatusIcon status={line.status} /> : null}
      sentence={
        <>
          <SessionName target={target} />
          <span className="shrink-0">did not reply</span>
        </>
      }
      preview={[line.status?.label, line.detail].filter(Boolean).join(" · ")}
      muted
      end={time}
    />
  );
};

/**
 * One line of an exchange, in the style of the tool lines: an icon, a sentence with the chip of
 * the session, the start of the text, and the state and the time on the right. A press shows its
 * call in the tool details. The chip and the status icon stay above the press area.
 */
const ExchangeLine = ({
  kind,
  messageId,
  label,
  icon,
  sentence,
  preview,
  muted = kind === "sent",
  end,
}: {
  kind: "sent" | "reply";
  /** The message of the call that a press shows in the tool details. */
  messageId: string;
  /** What the press area says to a screen reader. */
  label: string;
  icon: ReactNode;
  sentence: ReactNode;
  preview: string;
  /** The sent message and a missing reply show in muted color, a reply in the text color. */
  muted?: boolean;
  end: ReactNode;
}): ReactElement => {
  const details = useToolDetailsRow(messageId);
  return (
    <div data-testid={`agent-exchange-${kind}`} className="px-1 py-0.5">
      <div
        className={cn(
          "relative -mx-2 rounded-[7px] px-2",
          details && (details.isShown ? TOOL_ROW_SELECTED : TOOL_ROW_HOVER),
        )}
      >
        {details ? (
          <button
            type="button"
            aria-label={label}
            aria-pressed={details.isShown}
            className="absolute inset-0 cursor-pointer rounded-[7px] outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            onClick={details.onClick}
          />
        ) : null}
        <div className="pointer-events-none relative flex min-h-6 min-w-0 items-center gap-2 text-xs">
          <span className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
            {icon}
          </span>
          <span className="flex min-w-0 shrink items-center gap-1.5 font-medium text-foreground">
            {sentence}
          </span>
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              muted ? "text-muted-foreground" : "text-foreground/80",
            )}
          >
            {preview}
          </span>
          <span className="relative flex shrink-0 items-center gap-2 pl-2 text-[11px] text-muted-foreground tabular-nums">
            {end}
          </span>
        </div>
      </div>
    </div>
  );
};
