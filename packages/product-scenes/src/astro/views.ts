// The React view of each scene of the website for the Astro entry. The build renders them at build
// time, so static imports keep the styles of the scenes in the stylesheet of the page, without one
// more stylesheet request for each scene. The map holds only the scenes of the website, so the
// website loads no style of a scene that only the documentation shows. No page script imports
// this module.
import type { SceneViews } from "../frame/SceneFrame";
import { ActionsView } from "../scenes/actions/view";
import { AgentAssetsView } from "../scenes/agent-assets/view";
import { AgentBrowserView } from "../scenes/agent-browser/view";
import { AnnotateView } from "../scenes/annotate/view";
import { AnywhereView } from "../scenes/anywhere/view";
import { DelegateView } from "../scenes/delegate/view";
import { HandoffView } from "../scenes/handoff/view";
import { HtmlPreviewView } from "../scenes/html-preview/view";
import { SideChatView } from "../scenes/side-chat/view";
import { TeamShareView } from "../scenes/team-share/view";
import { WorkflowDesignerView } from "../scenes/workflow-designer/view";
import { AutopilotView } from "../scenes/autopilot/view";
import { ChatView } from "../scenes/chat/view";
import { GoalModeView } from "../scenes/goal-mode/view";
import { HeroView } from "../scenes/hero/view";
import { LocalView } from "../scenes/local/view";
import { McpView } from "../scenes/mcp/view";
import { PaletteView } from "../scenes/palette/view";
import { ProcessesView } from "../scenes/processes/view";
import { PromptsView } from "../scenes/prompts/view";
import { RuntimesView } from "../scenes/runtimes/view";
import { UsageView } from "../scenes/usage/view";
import { WorkflowView } from "../scenes/workflow/view";

export const ASTRO_VIEWS = {
  hero: HeroView,
  workflow: WorkflowView,
  palette: PaletteView,
  autopilot: AutopilotView,
  runtimes: RuntimesView,
  chat: ChatView,
  "goal-mode": GoalModeView,
  mcp: McpView,
  prompts: PromptsView,
  actions: ActionsView,
  local: LocalView,
  usage: UsageView,
  processes: ProcessesView,
  "agent-assets": AgentAssetsView,
  "agent-browser": AgentBrowserView,
  annotate: AnnotateView,
  anywhere: AnywhereView,
  delegate: DelegateView,
  handoff: HandoffView,
  "html-preview": HtmlPreviewView,
  "side-chat": SideChatView,
  "team-share": TeamShareView,
  "workflow-designer": WorkflowDesignerView,
} as const satisfies Partial<SceneViews>;

export type SiteSceneName = keyof typeof ASTRO_VIEWS;
