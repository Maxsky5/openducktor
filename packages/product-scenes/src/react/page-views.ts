// The static view of each scene for `PageScene`. A React server renders the view, so the page loads
// no view code. `scripts/page-styles.ts` reads the stylesheet imports of these views, so a host
// can bundle the styles of each scene. The map adds the scenes that only the
// documentation shows to the views of the website.
import { ASTRO_VIEWS } from "../astro/views";
import type { SceneViews } from "../frame/SceneFrame";
import { ArtifactsView } from "../scenes/artifacts/view";
import { ApproveMergedView } from "../scenes/approve-merged/view";
import { BrowserView } from "../scenes/browser/view";
import { CiChecksView } from "../scenes/ci-checks/view";
import { ComposerView } from "../scenes/composer/view";
import { ForkView } from "../scenes/fork/view";
import { GitConflictView } from "../scenes/git-conflict/view";
import { GitlabView } from "../scenes/gitlab/view";
import { GoalCommandView } from "../scenes/goal-command/view";
import { ImportSessionView } from "../scenes/import-session/view";
import { KeyboardShortcutsView } from "../scenes/keyboard-shortcuts/view";
import { MobileApproveView } from "../scenes/mobile-approve/view";
import { MobileDiffCommentView } from "../scenes/mobile-diff-comment/view";
import { MobileNeedsYouView } from "../scenes/mobile-needs-you/view";
import { MobilePairView } from "../scenes/mobile-pair/view";
import { MobilePullRequestView } from "../scenes/mobile-pull-request/view";
import { MobileQuestionView } from "../scenes/mobile-question/view";
import { MobileStartBuilderView } from "../scenes/mobile-start-builder/view";
import { MobileSteerView } from "../scenes/mobile-steer/view";
import { NewSessionView } from "../scenes/new-session/view";
import { PrCommentsView } from "../scenes/pr-comments/view";
import { QuestionView } from "../scenes/question/view";
import { QueueView } from "../scenes/queue/view";
import { TerminalView } from "../scenes/terminal/view";
import { FileTabsView } from "../scenes/file-tabs/view";
import { TerminalOutputView } from "../scenes/terminal-output/view";
import { CiteView } from "../scenes/cite/view";
import { SnoozeView } from "../scenes/snooze/view";
import { WorkflowEditorView } from "../scenes/workflow-editor/view";

export const PAGE_VIEWS = {
  ...ASTRO_VIEWS,
  composer: ComposerView,
  queue: QueueView,
  question: QuestionView,
  terminal: TerminalView,
  browser: BrowserView,
  "new-session": NewSessionView,
  fork: ForkView,
  "import-session": ImportSessionView,
  "ci-checks": CiChecksView,
  "pr-comments": PrCommentsView,
  "git-conflict": GitConflictView,
  "mobile-pair": MobilePairView,
  "mobile-needs-you": MobileNeedsYouView,
  "mobile-question": MobileQuestionView,
  "mobile-steer": MobileSteerView,
  "mobile-diff-comment": MobileDiffCommentView,
  "mobile-start-builder": MobileStartBuilderView,
  "mobile-approve": MobileApproveView,
  "mobile-pull-request": MobilePullRequestView,
  "goal-command": GoalCommandView,
  artifacts: ArtifactsView,
  gitlab: GitlabView,
  "approve-merged": ApproveMergedView,
  "workflow-editor": WorkflowEditorView,
  "keyboard-shortcuts": KeyboardShortcutsView,
  "file-tabs": FileTabsView,
  "terminal-output": TerminalOutputView,
  cite: CiteView,
  snooze: SnoozeView,
} as const satisfies SceneViews;
