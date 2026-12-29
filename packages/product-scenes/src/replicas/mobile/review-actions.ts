// The Quick Actions of a task in Human Review with a Builder session, in the order of the menu of
// the zap button. They come from buildAgentStudioQuickActions in
// packages/frontend-core/src/sessions/start/agent-studio-quick-actions.ts for a repository whose
// Git provider creates pull requests, so the menu offers Generate Pull Request.
import {
  CircleCheckBig,
  GitPullRequest,
  RotateCcw,
  SquareArrowOutUpRight,
  Undo2,
} from "lucide-react";
import type { MenuAction } from "./ActionMenu";

/** The quick actions of the task, in the order of the menu. */
export const HUMAN_REVIEW_ACTIONS: readonly MenuAction[] = [
  { id: "quick:pull_request", title: "Generate Pull Request", icon: GitPullRequest },
  { id: "task:human_request_changes", title: "Request Changes", icon: Undo2 },
  { id: "quick:qa_review", title: "Request QA Review", role: "qa" },
  {
    id: "quick:build_implementation_start",
    title: "Start Implementation",
    role: "build",
  },
  { id: "quick:spec_initial", title: "Start Spec", role: "spec" },
  { id: "quick:planner_initial", title: "Start Planner", role: "planner" },
  { id: "task:human_approve", title: "Approve Task", icon: CircleCheckBig },
  { id: "task:open_builder", title: "Open Builder", icon: SquareArrowOutUpRight },
  {
    id: "task:reset_implementation",
    title: "Reset Implementation",
    icon: RotateCcw,
    destructive: true,
  },
];

/** The item of the menu that opens the approval. */
export const APPROVE_ACTION = "task:human_approve";
