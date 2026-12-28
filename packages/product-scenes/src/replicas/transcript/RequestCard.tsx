// The frame of a pending request of a session, above the composer. agent-session-question-card.tsx
// and agent-session-approval-card.tsx share it with RequestCardHeader of request-card-header.tsx:
// the header names the request over its `description`, `meta` holds its status before the chevron
// that folds the card, and the children hold its body.
import { ChevronDown, type LucideIcon } from "lucide-react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import "./RequestCard.css";

type RequestCardProps = Omit<ComponentProps<"div">, "title"> & {
  kind: "question" | "approval";
  title: string;
  /** The line under the title: the title of the approval, or the header of the first question. */
  description: string;
  icon: LucideIcon;
  meta?: ReactNode;
};

export function RequestCard({
  kind,
  title,
  description,
  icon: Icon,
  meta,
  children,
  ...attributes
}: RequestCardProps): ReactElement {
  return (
    <div className="request" data-kind={kind} data-request="" {...attributes}>
      <div className="request-head">
        <span className="request-text">
          <span className="request-title">
            <Icon />
            {title}
          </span>
          <span className="request-description">{description}</span>
        </span>
        <span className="request-meta">
          {meta}
          <ChevronDown />
        </span>
      </div>
      <div className="request-body">{children}</div>
    </div>
  );
}
