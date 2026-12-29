import { LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGES } from "@openducktor/contracts";
import { HostInvokeError } from "@openducktor/host-client";
import { unknownOutcomeDetails } from "../../lib/command-outcome";

/** A failure of the user's own composer action, as the composer shows it. */
export type ComposerFailure = {
  /**
   * `result_unknown`: the host may have taken the action, so the app never repeats it.
   * `attachment_unavailable`: a draft attachment is no longer on the host.
   */
  kind: "result_unknown" | "attachment_unavailable" | "failed";
  title: string;
  message: string;
};

const MAX_CAUSE_DEPTH = 5;

/** Finds the error that matches in the cause chain of `error`. Senders wrap host errors. */
const findCause = <Match>(
  error: Error,
  read: (candidate: Error) => Match | undefined,
): Match | null => {
  let current: Error | null = error;
  for (let depth = 0; current && depth < MAX_CAUSE_DEPTH; depth += 1) {
    const match = read(current);
    if (match !== undefined) return match;
    current = current.cause instanceof Error ? current.cause : null;
  }
  return null;
};

const unavailableAttachment = (candidate: Error) =>
  candidate instanceof HostInvokeError &&
  LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGES.includes(candidate.message)
    ? candidate
    : undefined;

/**
 * Describes a failed send or queue action. A lost result shows "Result not confirmed" with the host
 * guidance. The draft stays, and the user decides whether to send again after the transcript
 * shows the current state.
 */
export const describeComposerFailure = (
  error: Error,
  {
    title,
    attachmentNames,
  }: {
    /** The title of other failures, such as "Could not send message". */
    title: string;
    /** The attachments of the draft, so the message can name the one to attach again. */
    attachmentNames: readonly string[];
  },
): ComposerFailure => {
  const lost = findCause(error, unknownOutcomeDetails);
  if (lost) {
    return {
      kind: "result_unknown",
      title: "Result not confirmed",
      message: `${lost.message} ${lost.nextAction} Check the transcript before you send it again.`,
    };
  }
  if (findCause(error, unavailableAttachment)) {
    const [only] = attachmentNames;
    const subject =
      attachmentNames.length === 1 && only ? `${only} is` : "An attachment of this message is";
    return {
      kind: "attachment_unavailable",
      title: "Attach the file again",
      message: `${subject} no longer on the host. Remove it from the draft and attach the file again.`,
    };
  }
  return { kind: "failed", title, message: error.message };
};
