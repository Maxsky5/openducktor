import { ChildRuntimeIcon } from "@/features/session-panels/session-child-rows";
import type { RunnerId, RuntimeKind } from "@openducktor/contracts";
import {
  isSubagentWaitingForInput,
  readSubagentDurationMs,
  readSubagentError,
  readSubagentSummary,
  SUBAGENT_WAITING_FOR_INPUT_LABEL,
  subagentDisplayName,
  subagentStatusLabel,
} from "@openducktor/frontend-core/sessions/session-view/subagent-activity";
import { AgentChatAssistantMessage } from "./agent-chat-assistant-message";
import type { SentChatCitation } from "@openducktor/frontend-core/citations/chat-citation-block";
import { SentFeedbackRow } from "@/features/feedback/sent-feedback-row";
import { AgentChatImageGeneration } from "./agent-chat-image-generation";
import type { AgentModelCatalog } from "@openducktor/core";
import { Brain, Cpu, FileX, Hammer, LoaderCircle } from "lucide-react";
import { Fragment, type ReactElement, type ReactNode, useState } from "react";
import type { SentBrowserAnnotation } from "@/features/browser-annotations/browser-annotation-message";
import type { SentReviewComment } from "@openducktor/frontend-core/drafts/review-comment-message";
import { AgentChatTerminalExcerptChip } from "./agent-chat-terminal-excerpt-chip";
import { cn } from "@/lib/utils";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentChatToolCallPresentation } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import { AgentChatAttachmentChip } from "./agent-chat-attachment-chip";
import { toTranscriptAttachment } from "@openducktor/frontend-core/drafts/agent-chat-attachments";
import { BrowserToolMessage } from "./agent-chat-browser-tool";
import { ComputerUseToolMessage } from "./agent-chat-computer-use";
import { AgentChatHtmlPreview } from "./agent-chat-html-preview";
import { readHtmlPreviewToolCall } from "@openducktor/frontend-core/sessions/messages/html-preview-tool";
import { AgentChatMarkdownRenderer } from "./agent-chat-markdown-renderer";
import { roleLabel } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model";
import {
  resolveInstructionsMessage,
  systemMessageLabel,
} from "@openducktor/frontend-core/sessions/messages/agent-chat-message-kind";
import type {
  SubagentMeta,
  ToolMeta,
} from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { RegularToolMessage } from "./agent-chat-regular-tool-message";
import { AgentChatTaskTool } from "./agent-chat-task-tool";
import {
  renderUserMessagePullRequestChip,
  renderUserMessageReferenceChip,
} from "./agent-chat-user-message-reference-chip";
import { AgentChatGoalChip } from "./agent-chat-goal-chip";
import {
  citationQuoteLine,
  type UserAttachmentPart,
  type UserMessageContentNode,
  type UserMessageOrigin,
  userMessageOriginLabel,
} from "@openducktor/frontend-core/sessions/messages/agent-chat-user-message-content";
import { AgentChatSessionChip } from "./agent-chat-session-chip";
import { AgentMessageSender, type AgentParty } from "./agent-chat-agent-message";
import { SessionExchange } from "./agent-chat-session-tool-message";
import {
  isAgentExchangeLine,
  readSessionToolLine,
} from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import { readUserMessageDisplayContent } from "./agent-chat-user-message-display";
import { AgentChatTranscriptProse } from "./agent-chat-transcript-prose";
import { WorkflowToolMessage } from "./agent-chat-workflow-tool-message";
import { DesignerToolOpenAction } from "./agent-chat-designer-tool-action";
import { readOdtWorkflowsToolCallName } from "@openducktor/frontend-core/sessions/messages/odt-tool-call";
import { ArtifactToolMessage } from "./agent-chat-artifact-tool-message";
import { AssistantRoleIcon } from "./agent-role-icon";
import { useChatWorkflowTask } from "./agent-chat-workflow-context";
import { formatAgentDuration } from "@openducktor/frontend-core/sessions/transcript/format-agent-duration";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { SubagentTranscriptButton } from "./subagent-transcript-button";
import { buildToolSummary } from "@openducktor/frontend-core/sessions/messages/tool-summary";
import type { WorkflowRoleId as AgentRole } from "@openducktor/workflows";

type MessageHeaderProps = {
  message: AgentChatMessage;
  timeLabel: string;
  showHeader: boolean;
  assistantRole: AgentRole | null;
  compactPadding: boolean;
};

export const MessageHeader = ({
  message,
  timeLabel,
  showHeader,
  assistantRole,
  compactPadding,
}: MessageHeaderProps): ReactElement | null => {
  const task = useChatWorkflowTask();
  if (!showHeader) {
    return null;
  }

  return (
    <header
      className={cn(
        "mb-1 flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground",
        message.role === "assistant" ? "mb-2" : "mb-1",
        compactPadding ? "" : "px-1",
      )}
    >
      <span className="inline-flex items-center gap-1">
        {message.role === "thinking" ? <Brain className="size-3" /> : null}
        {message.role === "tool" ? <Hammer className="size-3" /> : null}
        {message.role === "assistant" && assistantRole ? (
          <AssistantRoleIcon role={assistantRole} />
        ) : null}
        {message.role === "assistant" && assistantRole
          ? (task?.taskWorkflow.catalogRole(assistantRole)?.label ??
            roleLabel(message.role, message))
          : roleLabel(message.role, message)}
      </span>
      {timeLabel ? <span className="font-normal normal-case">{timeLabel}</span> : null}
    </header>
  );
};

type ReasoningMessageProps = {
  content: string;
  streaming: boolean;
};

const REASONING_MARKDOWN_CLASS_NAME = cn(
  "italic text-muted-foreground",
  "prose-p:my-0 prose-p:text-inherit",
  "prose-headings:my-1 prose-headings:text-inherit",
  "prose-ul:my-1 prose-ol:my-1",
  "prose-li:my-0.5 prose-li:text-inherit",
  "prose-strong:text-inherit prose-em:text-inherit prose-blockquote:text-inherit",
  "[&_code]:not-italic [&_pre]:not-italic",
);

const ReasoningMessage = ({ content, streaming }: ReasoningMessageProps): ReactElement => {
  const sourceText = streaming ? content || "Thinking…" : content;
  return (
    <div className="px-1 py-0.5 text-muted-foreground">
      <div className="space-y-0.5 text-[13px] leading-relaxed">
        <span className="block text-[11px] font-medium text-muted-foreground">Thinking:</span>
        <div className="min-w-0">
          <AgentChatMarkdownRenderer
            markdown={sourceText}
            streaming={streaming}
            variant="compact"
            className={REASONING_MARKDOWN_CLASS_NAME}
          />
        </div>
      </div>
    </div>
  );
};

const renderUserMessageInlineContent = (
  nodes: UserMessageContentNode[] | null,
): ReactElement | null => {
  if (!nodes) {
    return null;
  }

  return (
    <AgentChatTranscriptProse className="leading-6">
      {nodes.map((node) => {
        if (node.kind === "text") return <Fragment key={node.key}>{node.text}</Fragment>;
        if (node.kind === "goal_command") return <AgentChatGoalChip key={node.key} />;
        if (node.kind === "terminal_excerpt") {
          return (
            <AgentChatTerminalExcerptChip
              key={node.key}
              excerpt={node.excerpt}
              className="mx-1 align-middle"
            />
          );
        }
        if (node.kind === "pull_request") {
          return renderUserMessagePullRequestChip(node.pullRequest, node.key);
        }
        if (node.kind === "session") {
          return <AgentChatSessionChip key={node.key} address={node.session} title={node.title} />;
        }
        return renderUserMessageReferenceChip(node.part, node.key);
      })}
    </AgentChatTranscriptProse>
  );
};

type SessionNoticeMessageProps = {
  message: AgentChatMessage;
  timeLabel: string;
};

/** The status chip of a subagent takes the status colors of the theme, as a task status badge. */
const SUBAGENT_WAITING_CLASS_NAME = "border-warning-border bg-warning-surface text-warning-muted";

const subagentStatusClassName = (status: SubagentMeta["status"]): string => {
  if (status === "running") return "border-info-border bg-info-surface text-info-muted";
  if (status === "completed") return "border-success-border bg-success-surface text-success-muted";
  if (status === "cancelled") {
    return "border-cancelled-border bg-cancelled-surface text-cancelled-surface-foreground";
  }
  if (status === "error") {
    return "border-destructive-border bg-destructive-surface text-destructive-muted";
  }
  return SUBAGENT_WAITING_CLASS_NAME;
};

type SubagentMessageProps = {
  meta: SubagentMeta;
  parentSession: AgentSessionTranscriptTarget | null;
  timeLabel: string;
  subagentPendingApprovalCount?: number;
  subagentPendingQuestionCount?: number;
};

const SubagentMessage = ({
  meta,
  parentSession,
  timeLabel,
  subagentPendingApprovalCount = 0,
  subagentPendingQuestionCount = 0,
}: SubagentMessageProps): ReactElement => {
  const summary = readSubagentSummary(meta);
  const error = readSubagentError(meta);
  const isRunning = meta.status === "running";
  const isWaitingForInput = isSubagentWaitingForInput(
    meta,
    subagentPendingApprovalCount + subagentPendingQuestionCount,
  );
  const durationMs = readSubagentDurationMs(meta);
  const runtime = meta.sourceSession ?? parentSession;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <div className="rounded-md border border-border bg-pending-surface p-2">
          {runtime ? (
            <ChildRuntimeIcon runtime={runtime} />
          ) : (
            <Cpu className="size-4 text-pending-accent" />
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-start gap-2">
            <p className="truncate text-sm font-semibold text-foreground">
              {subagentDisplayName(meta)}
            </p>
            <span
              className={cn(
                "rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                isWaitingForInput
                  ? SUBAGENT_WAITING_CLASS_NAME
                  : subagentStatusClassName(meta.status),
              )}
            >
              {isWaitingForInput
                ? SUBAGENT_WAITING_FOR_INPUT_LABEL
                : subagentStatusLabel(meta.status)}
            </span>
            {meta.executionMode ? (
              <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                {meta.executionMode}
              </span>
            ) : null}
            <div className="ml-auto inline-flex shrink-0 items-center gap-2 pt-0.5 text-[11px] text-muted-foreground">
              {isRunning && !isWaitingForInput ? (
                <LoaderCircle className="size-3 animate-spin" />
              ) : null}
              {durationMs !== null ? <span>{formatAgentDuration(durationMs)}</span> : null}
              {timeLabel ? <span>{timeLabel}</span> : null}
            </div>
          </div>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              {summary ? (
                <AgentChatTranscriptProse className="text-sm text-muted-foreground line-clamp-2">
                  {summary}
                </AgentChatTranscriptProse>
              ) : null}
              {error ? (
                <AgentChatTranscriptProse className="text-sm font-medium text-destructive">
                  {error}
                </AgentChatTranscriptProse>
              ) : null}
            </div>
            <SubagentTranscriptButton parentSession={parentSession} meta={meta} />
          </div>
        </div>
      </div>
    </div>
  );
};

const SessionNoticeMessage = ({ message, timeLabel }: SessionNoticeMessageProps): ReactElement => {
  const meta = message.meta?.kind === "session_notice" ? message.meta : null;
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <p className="text-[11px] font-semibold uppercase tracking-wide opacity-80">
          {meta?.title ?? "Notice"}
        </p>
        <AgentChatTranscriptProse className="leading-6 text-inherit">
          {message.content}
        </AgentChatTranscriptProse>
      </div>
      {timeLabel ? <span className="shrink-0 text-[11px] opacity-70">{timeLabel}</span> : null}
    </div>
  );
};

// What a user message bubble shows: its feedback chips, its text with inline chips, and its
// attachments.
type UserMessageDisplay = {
  inline: ReactElement | null;
  citations: SentChatCitation[];
  reviewComments: SentReviewComment[];
  annotations: SentBrowserAnnotation[];
  attachments: UserAttachmentPart[];
  isUnread: boolean;
  origin: UserMessageOrigin | null;
};

const readUserMessageDisplay = (message: AgentChatMessage): UserMessageDisplay => {
  const { nodes, citations, reviewComments, annotations, attachments, isUnread, origin } =
    readUserMessageDisplayContent(message);
  return {
    inline: renderUserMessageInlineContent(nodes),
    citations,
    reviewComments,
    annotations: annotations ?? [],
    attachments,
    isUnread,
    origin,
  };
};

const hasFeedback = ({ citations, reviewComments, annotations }: UserMessageDisplay): boolean =>
  citations.length + reviewComments.length + annotations.length > 0;

const hasUserMessageDisplay = (display: UserMessageDisplay): boolean =>
  display.inline !== null || hasFeedback(display) || display.attachments.length > 0;

const UserMessageDisplayContent = ({ display }: { display: UserMessageDisplay }): ReactElement => {
  const { inline, citations, reviewComments, annotations, attachments } = display;
  const feedback = hasFeedback(display);
  return (
    <>
      {/* The feedback comes first, so the message reads as a reply to it. */}
      <SentFeedbackRow
        citations={citations}
        reviewComments={reviewComments}
        annotations={annotations}
        className={cn(inline && "mb-2")}
      />
      {inline}
      {attachments.length > 0 ? (
        <div
          className={cn("flex flex-wrap items-center gap-2", (inline || feedback) && "mt-2 mb-1")}
        >
          {attachments.map((part) => (
            <AgentChatAttachmentChip
              key={part.attachment.id}
              variant="transcript"
              attachment={toTranscriptAttachment(part.attachment)}
              className="w-32"
            />
          ))}
        </div>
      ) : null}
    </>
  );
};

/** The text, reference chips, and attachment chips of a user message, as its bubble shows them. */
export function UserMessageContent({ message }: { message: AgentChatMessage }): ReactElement {
  return <UserMessageDisplayContent display={readUserMessageDisplay(message)} />;
}

/** The first rendered line of a user message, or its first quote or attachment names without text. */
export function UserMessageFirstLine({ message }: { message: AgentChatMessage }): ReactElement {
  const { inline, citations, attachments } = readUserMessageDisplay(message);
  const attachmentNames = attachments.map((part) => part.attachment.name).join(", ");
  return (
    <div className="line-clamp-1">{inline ?? citationQuoteLine(citations) ?? attachmentNames}</div>
  );
}

const UserMessageBubble = ({
  children,
  isUnread,
}: {
  children: ReactNode;
  isUnread: boolean;
}): ReactElement => (
  <div
    data-slot="user-message-bubble"
    className={cn(
      "max-w-full rounded-xl rounded-br-sm px-3.5 py-2 text-foreground",
      isUnread
        ? "border border-dashed border-pending-border bg-pending-surface"
        : "bg-chat-surface shadow-chat",
    )}
  >
    {children}
  </div>
);

const UserMessageMeta = ({
  isUnread,
  originLabel,
  timeLabel,
}: {
  isUnread: boolean;
  originLabel: string | null;
  timeLabel: string;
}): ReactElement => (
  <div className="mt-1 flex items-center justify-end gap-2 px-1">
    {originLabel ? (
      <p className="text-right text-[11px] font-medium text-muted-foreground">{originLabel}</p>
    ) : null}
    {isUnread ? (
      <span
        className="rounded-full border border-pending-border bg-pending-surface px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-pending-surface-foreground"
        title="The agent has not read this message yet."
      >
        Unread
      </span>
    ) : null}
    {timeLabel ? (
      <p className="text-right text-[11px] font-medium text-muted-foreground">{timeLabel}</p>
    ) : null}
  </div>
);

/** The sender of a message that another agent or the OpenDucktor tools sent, or null. */
const readAgentParty = (origin: UserMessageOrigin | null): AgentParty | null => {
  if (!origin || origin.kind === "automation") return null;
  if (origin.kind === "tools") return { kind: "tools" };
  return {
    kind: "session",
    session: origin.session,
    label: origin.displayName,
    title: origin.displayName,
  };
};

const UserMessage = ({
  message,
  timeLabel,
}: {
  message: AgentChatMessage;
  timeLabel: string;
}): ReactElement => {
  const display = readUserMessageDisplay(message);
  const { isUnread, origin } = display;
  // A message that another agent or the tools sent names its sender above the bubble.
  const agentParty = readAgentParty(origin);
  const originLabel = origin && !agentParty ? userMessageOriginLabel(origin) : null;

  return (
    <>
      {agentParty ? <AgentMessageSender party={agentParty} /> : null}
      {hasUserMessageDisplay(display) ? (
        <UserMessageBubble isUnread={isUnread}>
          <UserMessageDisplayContent display={display} />
        </UserMessageBubble>
      ) : null}
      {isUnread || originLabel || timeLabel ? (
        <UserMessageMeta isUnread={isUnread} originLabel={originLabel} timeLabel={timeLabel} />
      ) : null}
    </>
  );
};

type MessageBodyProps = {
  message: AgentChatMessage;
  modelCatalog: AgentModelCatalog | null;
  sessionRuntimeKind: RuntimeKind | null;
  parentSession: AgentSessionTranscriptTarget | null;
  assistantAccentColor: string | undefined;
  isStreamingAssistantMessage: boolean;
  timeLabel: string;
  systemPromptBody: string;
  sessionWorkingDirectory?: string | null | undefined;
  toolCallPresentation: AgentChatToolCallPresentation | null;
  subagentPendingApprovalCount?: number;
  subagentPendingQuestionCount?: number;
};

type ToolMessageBodyProps = {
  message: AgentChatMessage;
  meta: ToolMeta;
  timeLabel: string;
  /** The runner of the session, which reads the files of its tool calls. */
  sessionRunnerId: RunnerId | null;
  sessionWorkingDirectory?: string | null | undefined;
  toolCallPresentation: AgentChatToolCallPresentation | null;
};

/**
 * A send to another agent or a wait for its reply that the transcript does not pair, as a
 * conversation of its own. A failed call keeps its tool line with the error.
 */
const renderLoneSessionExchange = (
  message: AgentChatMessage,
  meta: ToolMeta,
): ReactElement | null => {
  const line = readSessionToolLine(meta);
  if (!line || !isAgentExchangeLine(line) || meta.status === "error") return null;
  const call = { message, meta, line };
  return line.kind === "send" ? (
    <SessionExchange send={call} wait={null} />
  ) : (
    <SessionExchange send={null} wait={call} />
  );
};

const ToolMessageBody = ({
  message,
  meta,
  timeLabel,
  sessionRunnerId,
  sessionWorkingDirectory,
  toolCallPresentation,
}: ToolMessageBodyProps): ReactElement => {
  // A blocked call shows one line and the reason of the policy, whatever its tool.
  if (meta.denial) {
    return (
      <RegularToolMessage
        meta={meta}
        messageId={message.id}
        messageContent={message.content}
        messageTimestamp={message.timestamp}
        timeLabel={timeLabel}
        sessionWorkingDirectory={sessionWorkingDirectory}
        displayName={toolCallPresentation?.displayName ?? meta.tool}
      />
    );
  }
  if (meta.toolType === "computer_use") {
    return (
      <ComputerUseToolMessage
        meta={meta}
        messageTimestamp={message.timestamp}
        timeLabel={timeLabel}
      />
    );
  }
  const preview = readHtmlPreviewToolCall(meta);
  if (preview !== null) {
    return <AgentChatHtmlPreview preview={preview} />;
  }
  const exchange = renderLoneSessionExchange(message, meta);
  if (exchange) return exchange;
  if (!toolCallPresentation) {
    throw new Error(`Tool Call presentation is missing for ${meta.tool}.`);
  }
  if (toolCallPresentation.kind === "browser") {
    return (
      <BrowserToolMessage
        runnerId={sessionRunnerId}
        meta={meta}
        action={toolCallPresentation.action}
        messageTimestamp={message.timestamp}
        timeLabel={timeLabel}
      />
    );
  }
  if (toolCallPresentation.kind === "artifact") {
    if (toolCallPresentation.operation === "delete") {
      return (
        <WorkflowToolMessage
          meta={meta}
          messageId={message.id}
          messageTimestamp={message.timestamp}
          timeLabel={timeLabel}
          displayName={toolCallPresentation.displayName}
          summary={buildToolSummary(meta, message.content)}
          icon={<FileX className="size-3.5" />}
        />
      );
    }
    return (
      <ArtifactToolMessage
        meta={meta}
        messageId={message.id}
        messageTimestamp={message.timestamp}
        timeLabel={timeLabel}
      />
    );
  }
  if (toolCallPresentation.kind === "workflow") {
    return (
      <WorkflowToolMessage
        meta={meta}
        messageId={message.id}
        odtTool={toolCallPresentation.odtTool}
        messageTimestamp={message.timestamp}
        timeLabel={timeLabel}
        displayName={toolCallPresentation.displayName}
        summary={buildToolSummary(meta, message.content)}
        action={
          readOdtWorkflowsToolCallName(meta.tool) === null ? null : (
            <DesignerToolOpenAction meta={meta} />
          )
        }
      />
    );
  }
  return (
    <RegularToolMessage
      meta={meta}
      messageId={message.id}
      messageContent={message.content}
      messageTimestamp={message.timestamp}
      timeLabel={timeLabel}
      sessionWorkingDirectory={sessionWorkingDirectory}
      displayName={toolCallPresentation.displayName}
    />
  );
};

const SystemMessageDisclosure = ({
  label,
  text,
  children,
}: {
  label: string;
  text: string;
  children: ReactNode;
}): ReactElement => {
  const [isBodyMounted, setIsBodyMounted] = useState(false);
  return (
    <details
      className="rounded border border-border"
      onToggle={(event) => {
        if (!event.currentTarget.open) setIsBodyMounted(false);
      }}
    >
      <summary
        className="cursor-pointer px-2 py-1 text-xs font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClickCapture={(event) => {
          // SAFETY: This summary is a direct child of the details element above.
          const disclosure = event.currentTarget.parentElement as HTMLDetailsElement;
          setIsBodyMounted(!disclosure.open);
        }}
      >
        {label}
      </summary>
      <div
        className={cn(
          "border-t border-border p-2",
          !isBodyMounted && "whitespace-pre-wrap break-words",
        )}
      >
        {isBodyMounted ? children : text}
      </div>
    </details>
  );
};

const renderSystemMessage = (
  message: AgentChatMessage,
  systemPromptBody: string,
  sessionRuntimeKind: RuntimeKind | null,
): ReactElement | null => {
  const instructions = resolveInstructionsMessage(message, systemPromptBody);
  if (instructions) {
    return (
      <SystemMessageDisclosure label={instructions.toggleLabel} text={instructions.markdown}>
        <AgentChatMarkdownRenderer markdown={instructions.markdown} variant="compact" />
      </SystemMessageDisclosure>
    );
  }
  if (message.role !== "system" || sessionRuntimeKind !== "opencode") return null;
  return (
    <SystemMessageDisclosure label={systemMessageLabel(message)} text={message.content}>
      <AgentChatTranscriptProse className="leading-6 text-foreground">
        {message.content}
      </AgentChatTranscriptProse>
    </SystemMessageDisclosure>
  );
};

export const MessageBody = ({
  message,
  modelCatalog,
  sessionRuntimeKind,
  parentSession,
  assistantAccentColor,
  isStreamingAssistantMessage,
  timeLabel,
  systemPromptBody,
  sessionWorkingDirectory,
  toolCallPresentation,
  subagentPendingApprovalCount = 0,
  subagentPendingQuestionCount = 0,
}: MessageBodyProps): ReactElement => {
  const meta = message.meta;

  if (meta?.kind === "image_generation") {
    return <AgentChatImageGeneration part={meta} />;
  }

  if (meta?.kind === "reasoning") {
    return <ReasoningMessage content={message.content} streaming={!meta.completed} />;
  }

  if (meta?.kind === "tool") {
    if (toolCallPresentation?.kind === "task" && !meta.denial) {
      return (
        <AgentChatTaskTool
          meta={meta}
          messageId={message.id}
          tool={toolCallPresentation.taskTool}
          timeLabel={timeLabel}
          messageContent={message.content}
          messageTimestamp={message.timestamp}
          sessionWorkingDirectory={sessionWorkingDirectory}
        />
      );
    }
    return (
      <ToolMessageBody
        message={message}
        meta={meta}
        timeLabel={timeLabel}
        sessionRunnerId={parentSession?.runnerId ?? null}
        sessionWorkingDirectory={sessionWorkingDirectory}
        toolCallPresentation={toolCallPresentation}
      />
    );
  }

  if (meta?.kind === "subagent") {
    return (
      <SubagentMessage
        meta={meta}
        parentSession={parentSession}
        timeLabel={timeLabel}
        subagentPendingApprovalCount={subagentPendingApprovalCount}
        subagentPendingQuestionCount={subagentPendingQuestionCount}
      />
    );
  }

  if (meta?.kind === "session_notice") {
    return <SessionNoticeMessage message={message} timeLabel={timeLabel} />;
  }

  const systemMessage = renderSystemMessage(message, systemPromptBody, sessionRuntimeKind);
  if (systemMessage) return systemMessage;

  if (message.role === "user") {
    return <UserMessage message={message} timeLabel={timeLabel} />;
  }

  if (message.role === "thinking" || message.role === "system") {
    return (
      <AgentChatTranscriptProse className="leading-6 text-foreground">
        {message.content}
      </AgentChatTranscriptProse>
    );
  }

  if (message.role === "assistant") {
    return (
      <AgentChatAssistantMessage
        message={message}
        modelCatalog={modelCatalog}
        sessionRuntimeKind={sessionRuntimeKind}
        assistantAccentColor={assistantAccentColor}
        isStreamingAssistantMessage={isStreamingAssistantMessage}
      />
    );
  }

  return <AgentChatMarkdownRenderer markdown={message.content} variant="document" />;
};
