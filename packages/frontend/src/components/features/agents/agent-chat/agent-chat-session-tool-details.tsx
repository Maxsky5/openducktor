import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { readToolDetailsError } from "@openducktor/frontend-core/sessions/messages/agent-chat-tool-presentation";
import {
  SESSION_REPLY_CUT_NOTE,
  type SessionToolLine,
} from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import { plural } from "@openducktor/frontend-core/lib/plural";
import {
  readSessionReadPage,
  SESSION_READ_CUT_NOTE,
  type SessionReadSender,
} from "@openducktor/frontend-core/sessions/messages/session-read-page";
import { Bot, Plug, User, Zap } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { AgentChatMarkdownRenderer } from "./agent-chat-markdown-renderer";
import { SessionToolStatusIcon } from "./agent-chat-session-tool-status";
import { SessionToolTargetChip } from "./agent-chat-session-tool-target";
import {
  DetailsCopyButton,
  DetailsError,
  DetailsHeading,
  RawCallData,
  type ToolDetailsTiming,
} from "./agent-chat-tool-details-content";
import { toolIcon } from "./agent-chat-tool-icon";

/** A labeled part of the details, such as the session or the message. */
const DetailsSection = ({
  label,
  action,
  children,
}: {
  label: string;
  action?: ReactNode;
  children: ReactNode;
}): ReactElement => (
  <section aria-label={label} className="flex flex-col gap-1.5">
    <div className="flex h-7 items-center justify-between gap-2">
      <h4 className="text-xs font-medium">{label}</h4>
      {action}
    </div>
    {children}
  </section>
);

/** A message between agents as Markdown, in a block that the reader can copy. */
const MessageSection = ({
  label,
  text,
  notes = [],
}: {
  label: string;
  text: string;
  notes?: readonly string[];
}): ReactElement => (
  <DetailsSection
    label={label}
    action={<DetailsCopyButton text={text} what={label.toLowerCase()} className="-mr-1.5" />}
  >
    <div className="min-w-0 rounded-lg border border-border px-3 py-2.5 text-sm leading-6 [overflow-wrap:anywhere]">
      <AgentChatMarkdownRenderer markdown={text} variant="compact" />
    </div>
    {notes.map((note) => (
      <p key={note} className="text-[11px] leading-4 text-muted-foreground">
        {note}
      </p>
    ))}
  </DetailsSection>
);

const SENDER_ICONS = { user: User, agent: Bot, automation: Zap, tools: Plug } as const;

/** Who wrote a message of a read session: a chip for another agent, else an icon and a name. */
const ReadSender = ({ sender }: { sender: SessionReadSender }): ReactElement => {
  if (sender.kind === "session") return <SessionToolTargetChip target={sender.target} />;
  const Icon = SENDER_ICONS[sender.kind];
  return (
    <span className="flex min-w-0 items-center gap-1.5 font-medium">
      <Icon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate">{sender.label}</span>
    </span>
  );
};

const PageEdge = ({ children }: { children: string }): ReactElement => (
  <li className="px-3 py-2 text-[11px] leading-4 text-muted-foreground">{children}</li>
);

/**
 * The messages that a read of a session got, oldest first, as a short transcript: who wrote each
 * one, when, and its text as Markdown. The list says when the session has messages before or
 * after them.
 */
const ReadMessages = ({ meta }: { meta: ToolMeta }): ReactElement | null => {
  const page = readSessionReadPage(meta);
  if (!page) return null;
  return (
    <DetailsSection
      label="Messages"
      action={
        <span className="text-[11px] text-muted-foreground tabular-nums">
          {plural(page.messages.length, "message")}
        </span>
      }
    >
      <ol className="divide-y divide-border rounded-lg border border-border">
        {page.hasEarlier ? <PageEdge>Earlier messages are not in this read.</PageEdge> : null}
        {page.messages.map((message) => (
          <li key={message.key} className="space-y-1 px-3 py-2.5">
            <div className="flex min-w-0 items-center gap-2 text-xs">
              <ReadSender sender={message.sender} />
              <span className="ml-auto shrink-0 text-[11px] text-muted-foreground tabular-nums">
                {message.time}
              </span>
            </div>
            <div className="text-sm leading-6 [overflow-wrap:anywhere]">
              <AgentChatMarkdownRenderer markdown={message.text} variant="compact" />
            </div>
            {message.isCut ? (
              <p className="text-[11px] leading-4 text-muted-foreground">{SESSION_READ_CUT_NOTE}</p>
            ) : null}
          </li>
        ))}
        {page.messages.length === 0 ? <PageEdge>The read got no messages.</PageEdge> : null}
        {page.hasLater ? <PageEdge>Later messages are not in this read.</PageEdge> : null}
      </ol>
    </DetailsSection>
  );
};

/**
 * The details of a session tool call that reads or messages another session: the session, what
 * happened to a sent message, the message and the reply as Markdown, the messages that a read got,
 * and the raw input and output, closed at first.
 */
export const SessionToolDetails = ({
  meta,
  line,
  title,
  workingDirectory,
  closeAction,
  messageTimestamp,
  timeLabel,
}: {
  meta: ToolMeta;
  line: SessionToolLine;
  title: string;
  workingDirectory: string | null;
  closeAction?: ReactNode;
} & ToolDetailsTiming): ReactElement => {
  const error = readToolDetailsError(meta);
  const { message, status, detail } = line;
  const isSend = line.kind === "send";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pt-4 pb-5">
        <DetailsHeading
          icon={toolIcon(meta)}
          title={title}
          meta={meta}
          messageTimestamp={messageTimestamp}
          timeLabel={timeLabel}
          closeAction={closeAction}
        />
        {error ? <DetailsError error={error} /> : null}
        {line.target ? (
          <DetailsSection label="Session">
            <div className="flex min-w-0">
              <SessionToolTargetChip target={line.target} />
            </div>
          </DetailsSection>
        ) : null}
        {status ? (
          <DetailsSection label={isSend ? "Delivery" : "Result"}>
            <div className="flex items-start gap-2 text-xs leading-5">
              <span className="flex h-5 items-center">
                <SessionToolStatusIcon status={status} />
              </span>
              <p className="min-w-0">
                <span className="font-medium">{status.label}.</span>{" "}
                <span className="text-muted-foreground">{status.description}</span>
              </p>
            </div>
          </DetailsSection>
        ) : null}
        {isSend && message ? <MessageSection label="Message" text={message.text} /> : null}
        {!isSend && message ? (
          <MessageSection
            label="Reply"
            text={message.text}
            notes={message.isCut ? [SESSION_REPLY_CUT_NOTE] : []}
          />
        ) : null}
        {line.kind === "read" ? <ReadMessages meta={meta} /> : null}
        {detail ? <p className="text-xs leading-5 text-muted-foreground">{detail}</p> : null}
        <RawCallData meta={meta} workingDirectory={workingDirectory} />
      </div>
    </div>
  );
};
