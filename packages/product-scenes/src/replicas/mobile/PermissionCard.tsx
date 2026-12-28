// A Permission Prompt of a mobile session, as permission-prompt-card.tsx in
// apps/mobile/src/features/session/pending-input: the amber request card with the details of the
// request in short lines, and the replies that the runtime offers, in request order. More than two
// replies stack at the full width, as here.
import type { ReactElement } from "react";
import { ReplyButton, type ReplyVariant, RequestCard, REQUEST_LABELS } from "./RequestCard";
import "./PermissionCard.css";

/** A reply of the request: its outcome, its label, and its look. */
type PermissionReply = { outcome: string; label: string; variant: ReplyVariant };

/** The fields of AgentApprovalRequest that the card shows. */
export type PermissionRequest = {
  title: string;
  /** What the operation can change, such as "Effect unknown". */
  mutation?: string;
  summary?: string;
  command?: string;
  workingDirectory?: string;
  action?: string;
  replies: readonly PermissionReply[];
};

export function PermissionCard({
  request,
  hidden,
}: {
  request: PermissionRequest;
  hidden?: boolean | undefined;
}): ReactElement {
  const { title, mutation, summary, command, workingDirectory, action, replies } = request;
  return (
    <RequestCard
      kind="permission"
      description={title}
      status={REQUEST_LABELS.permissionStatus}
      hidden={hidden}
    >
      <div className="mob-approval">
        <p className="mob-approval-title">{title}</p>
        {mutation && <p className="mob-approval-muted">{mutation}</p>}
        {summary && <p>{summary}</p>}
        {command && (
          <div>
            <p>Command: {command}</p>
            {workingDirectory && <p className="mob-approval-muted">In {workingDirectory}</p>}
          </div>
        )}
        {action && <p>Action: {action}</p>}
      </div>
      <div className="mob-replies">
        {replies.map((reply) => (
          <ReplyButton
            key={reply.outcome}
            label={reply.label}
            variant={reply.variant}
            reply={reply.outcome}
          />
        ))}
      </div>
    </RequestCard>
  );
}
