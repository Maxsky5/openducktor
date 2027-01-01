import {
  type TaskWorktreeIssue,
  useWorktreeNotice,
} from "@openducktor/frontend-core/git/task/use-task-worktree-recovery";
import { LoaderCircle, RefreshCw, RotateCcw } from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { WorktreeBranchDialog } from "../worktree-branch-dialog";
import { AgentChatNoticeRow } from "./agent-chat-notice-row";

/** Says that the task worktree of the chat is missing, and restores it in one click. */
export function AgentChatWorktreeNotice(issue: TaskWorktreeIssue): ReactElement {
  const notice = useWorktreeNotice(issue);
  const Icon = notice.kind === "restore" ? RotateCcw : RefreshCw;
  return (
    <>
      <AgentChatNoticeRow title={notice.title} detail={notice.detail} error={notice.error}>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 gap-1.5"
          disabled={notice.isPending}
          aria-busy={notice.isPending}
          onClick={notice.onAction}
        >
          {notice.isPending ? (
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Icon className="size-3.5" aria-hidden="true" />
          )}
          {notice.actionLabel}
        </Button>
      </AgentChatNoticeRow>
      <WorktreeBranchDialog choice={notice.choice} />
    </>
  );
}
