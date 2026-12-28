// The pull request link of a task card in kanban-task-card.tsx: pull-request-link.tsx, open or
// merged.
import type { ReactElement } from "react";
import { PullRequestLink } from "../studio/PullRequestLink";
import "./Badge.css";

type PrBadgeProps = { number: number; merged?: boolean };

export function PrBadge({ number, merged = false }: PrBadgeProps): ReactElement {
  return (
    <span className="pr-badge" data-pr-badge="">
      <PullRequestLink number={number} merged={merged} />
    </span>
  );
}
