// The React view of each scene, loaded on demand, so a host that renders one scene loads only its
// view and its styles.
import { TOUR_VIEWS } from "./tour-views";
import type { ComponentType } from "react";
import type { ViewPropsOf } from "./frame/SceneFrame";
import type { SceneName } from "./registry";

/** The loader of the view of each scene. */
export type SceneViewLoaders = {
  [Name in SceneName]: () => Promise<ComponentType<ViewPropsOf<Name>>>;
};

export const VIEWS = {
  hero: TOUR_VIEWS.hero,
  workflow: async () => (await import("./scenes/workflow/view")).WorkflowView,
  palette: TOUR_VIEWS.palette,
  autopilot: async () => (await import("./scenes/autopilot/view")).AutopilotView,
  runtimes: async () => (await import("./scenes/runtimes/view")).RuntimesView,
  chat: async () => (await import("./scenes/chat/view")).ChatView,
  mcp: async () => (await import("./scenes/mcp/view")).McpView,
  prompts: async () => (await import("./scenes/prompts/view")).PromptsView,
  actions: async () => (await import("./scenes/actions/view")).ActionsView,
  local: async () => (await import("./scenes/local/view")).LocalView,
  composer: async () => (await import("./scenes/composer/view")).ComposerView,
  queue: async () => (await import("./scenes/queue/view")).QueueView,
  question: async () => (await import("./scenes/question/view")).QuestionView,
  terminal: async () => (await import("./scenes/terminal/view")).TerminalView,
  browser: async () => (await import("./scenes/browser/view")).BrowserView,
  annotate: async () => (await import("./scenes/annotate/view")).AnnotateView,
  "agent-browser": async () => (await import("./scenes/agent-browser/view")).AgentBrowserView,
  "new-session": async () => (await import("./scenes/new-session/view")).NewSessionView,
  fork: async () => (await import("./scenes/fork/view")).ForkView,
  "import-session": async () => (await import("./scenes/import-session/view")).ImportSessionView,
  "ci-checks": async () => (await import("./scenes/ci-checks/view")).CiChecksView,
  "pr-comments": async () => (await import("./scenes/pr-comments/view")).PrCommentsView,
  "git-conflict": async () => (await import("./scenes/git-conflict/view")).GitConflictView,
  "mobile-pair": async () => (await import("./scenes/mobile-pair/view")).MobilePairView,
  "mobile-needs-you": async () =>
    (await import("./scenes/mobile-needs-you/view")).MobileNeedsYouView,
  "mobile-question": async () => (await import("./scenes/mobile-question/view")).MobileQuestionView,
  "mobile-steer": async () => (await import("./scenes/mobile-steer/view")).MobileSteerView,
  "mobile-diff-comment": async () =>
    (await import("./scenes/mobile-diff-comment/view")).MobileDiffCommentView,
  "mobile-start-builder": async () =>
    (await import("./scenes/mobile-start-builder/view")).MobileStartBuilderView,
  "mobile-approve": async () => (await import("./scenes/mobile-approve/view")).MobileApproveView,
  "mobile-pull-request": async () =>
    (await import("./scenes/mobile-pull-request/view")).MobilePullRequestView,
  "goal-mode": async () => (await import("./scenes/goal-mode/view")).GoalModeView,
  "goal-command": async () => (await import("./scenes/goal-command/view")).GoalCommandView,
  artifacts: async () => (await import("./scenes/artifacts/view")).ArtifactsView,
  gitlab: async () => (await import("./scenes/gitlab/view")).GitlabView,
  "approve-merged": async () => (await import("./scenes/approve-merged/view")).ApproveMergedView,
  "keyboard-shortcuts": async () =>
    (await import("./scenes/keyboard-shortcuts/view")).KeyboardShortcutsView,
  usage: async () => (await import("./scenes/usage/view")).UsageView,
  processes: async () => (await import("./scenes/processes/view")).ProcessesView,
  "workflow-editor": TOUR_VIEWS["workflow-editor"],
  anywhere: async () => (await import("./scenes/anywhere/view")).AnywhereView,
  delegate: async () => (await import("./scenes/delegate/view")).DelegateView,
  "side-chat": async () => (await import("./scenes/side-chat/view")).SideChatView,
  handoff: async () => (await import("./scenes/handoff/view")).HandoffView,
  "file-tabs": async () => (await import("./scenes/file-tabs/view")).FileTabsView,
  "terminal-output": async () => (await import("./scenes/terminal-output/view")).TerminalOutputView,
  "html-preview": async () => (await import("./scenes/html-preview/view")).HtmlPreviewView,
  cite: async () => (await import("./scenes/cite/view")).CiteView,
  "agent-assets": async () => (await import("./scenes/agent-assets/view")).AgentAssetsView,
  "team-share": async () => (await import("./scenes/team-share/view")).TeamShareView,
  "workflow-designer": async () =>
    (await import("./scenes/workflow-designer/view")).WorkflowDesignerView,
  snooze: async () => (await import("./scenes/snooze/view")).SnoozeView,
} as const satisfies SceneViewLoaders;
