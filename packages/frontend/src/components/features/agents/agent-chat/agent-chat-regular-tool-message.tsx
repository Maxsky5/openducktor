import type { RunnerId } from "@openducktor/contracts";
import { type ReactElement, useMemo } from "react";
import {
  FILE_DIFF_UNAVAILABLE_MESSAGE,
  hasExpandableToolDetails,
  isDeferredFileEditEntry,
  readToolDetailAvailability,
  readToolFileEdits,
} from "@openducktor/frontend-core/sessions/messages/agent-chat-tool-presentation";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { extractToolCallImages } from "@openducktor/frontend-core/sessions/messages/tool-images";
import { cn } from "@/lib/utils";
import { AgentChatFileEditCard } from "./agent-chat-file-edit-card";
import { AgentChatImageStrip } from "./agent-chat-image-strip";
import { QuestionToolAnswers } from "./agent-chat-question-tool-answers";
import { RegularToolSummary } from "./agent-chat-regular-tool-summary";
import { readSessionToolLine } from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import { ToolDenialNotice } from "./agent-chat-tool-denial";
import { useToolDetailsRow } from "./agent-chat-tool-details-store";
import { TOOL_ROW_HOVER, TOOL_ROW_SELECTED } from "./agent-chat-tool-row-states";

type RegularToolMessageProps = {
  meta: ToolMeta;
  messageId: string;
  messageContent: string;
  messageTimestamp: string;
  timeLabel: string;
  runnerId?: RunnerId | null | undefined;
  sessionWorkingDirectory?: string | null | undefined;
  displayName: string;
};

/**
 * One compact line of a tool call. A press on a call with input, output, or an error shows them
 * in the tool details panel. The message of a send to another session or its reply, question
 * answers, file edit cards, and why a policy blocked the call show under the line.
 */
export const RegularToolMessage = ({
  meta,
  messageId,
  messageContent,
  messageTimestamp,
  timeLabel,
  runnerId = null,
  sessionWorkingDirectory,
  displayName,
}: RegularToolMessageProps): ReactElement => {
  const details = useToolDetailsRow(messageId);
  const sessionTarget = readSessionToolLine(meta)?.target;
  // The session of the call shows as a chip that takes clicks.
  const hasSessionChip = sessionTarget?.address != null || sessionTarget?.sessionId != null;
  const hasDetails = hasExpandableToolDetails(readToolDetailAvailability(meta));
  const { edits: fileEditData, diffUnavailable: fileDiffUnavailable } = readToolFileEdits(
    meta,
    sessionWorkingDirectory,
  );
  const toolImages = useMemo(
    () => extractToolCallImages(meta, sessionWorkingDirectory),
    [meta, sessionWorkingDirectory],
  );

  const summaryRow = (
    <RegularToolSummary
      meta={meta}
      messageContent={messageContent}
      messageTimestamp={messageTimestamp}
      timeLabel={timeLabel}
      sessionWorkingDirectory={sessionWorkingDirectory}
      displayName={displayName}
    />
  );

  return (
    <div className="space-y-1 px-1 py-0.5">
      {details ? (
        <ToolLinePress
          details={details}
          hasDetails={hasDetails}
          coverChips={hasSessionChip}
          label={`${displayName} details`}
        >
          {summaryRow}
        </ToolLinePress>
      ) : (
        summaryRow
      )}

      {/* The notice sits outside the row button, so its Allow button is not nested in it. */}
      {meta.denial ? <ToolDenialNotice callId={meta.callId} denial={meta.denial} /> : null}

      <QuestionToolAnswers meta={meta} />

      {fileEditData.map((data) => (
        <AgentChatFileEditCard
          key={data.filePath}
          data={data}
          deferredMeta={isDeferredFileEditEntry(data, meta) ? meta : undefined}
          workingDirectory={sessionWorkingDirectory}
        />
      ))}
      {fileDiffUnavailable ? (
        <p className="text-xs text-muted-foreground">{FILE_DIFF_UNAVAILABLE_MESSAGE}</p>
      ) : null}

      {toolImages.length > 0 ? (
        <AgentChatImageStrip
          images={toolImages}
          runnerId={runnerId}
          label={`${displayName} images`}
          dialogTitle={displayName}
          className="pl-[22px]"
        />
      ) : null}
    </div>
  );
};

const PRESS_FOCUS_CLASS_NAME =
  "rounded-[7px] outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

/**
 * The press area of a tool line that shows its details. A line that holds chips keeps them out of
 * the button, so each chip stays a button of its own: the button then covers the line under them,
 * as on a workflow card.
 */
function ToolLinePress({
  details,
  hasDetails,
  coverChips,
  label,
  children,
}: {
  details: NonNullable<ReturnType<typeof useToolDetailsRow>>;
  hasDetails: boolean;
  coverChips: boolean;
  label: string;
  children: ReactElement;
}): ReactElement {
  const pressProps = {
    type: "button" as const,
    disabled: !hasDetails,
    "aria-pressed": hasDetails ? details.isShown : undefined,
    onClick: hasDetails ? details.onClick : undefined,
  };
  const stateClassName = hasDetails && (details.isShown ? TOOL_ROW_SELECTED : TOOL_ROW_HOVER);
  if (!coverChips) {
    return (
      <button
        {...pressProps}
        className={cn(
          "relative -mx-2 block w-[calc(100%+1rem)] px-2 text-left text-inherit",
          PRESS_FOCUS_CLASS_NAME,
          hasDetails && "cursor-pointer",
          stateClassName,
        )}
      >
        {children}
      </button>
    );
  }
  return (
    <div className={cn("relative -mx-2 rounded-[7px] px-2", stateClassName)}>
      <button
        {...pressProps}
        aria-label={label}
        className={cn("absolute inset-0", PRESS_FOCUS_CLASS_NAME, hasDetails && "cursor-pointer")}
      />
      <div className="pointer-events-none relative">{children}</div>
    </div>
  );
}
