import {
  Bot,
  CircleHelp,
  Columns3,
  FileText,
  Folder,
  FolderGit2,
  GitPullRequest,
  Globe,
  ListChecks,
  ListTodo,
  type LucideIcon,
  MessageSquareText,
  MousePointerClick,
  PencilLine,
  Radio,
  Reply,
  ScrollText,
  Search,
  Send,
  Settings2,
  Spline,
  Terminal,
  Trash2,
  Undo2,
  Upload,
  Workflow,
  Wrench,
} from "lucide-react";
import type { ReactElement } from "react";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  type OdtToolIconKind,
  readOdtToolName,
} from "@openducktor/frontend-core/sessions/messages/odt-tool-call";
import {
  ODT_LIST_SESSIONS_TOOL_NAME,
  ODT_WORKSPACE_DISCOVERY_TOOL_NAME,
  ODT_READ_SESSION_TOOL_NAME,
  ODT_SEND_SESSION_MESSAGE_TOOL_NAME,
  ODT_WAIT_SESSION_REPLY_TOOL_NAME,
  type OdtToolName,
} from "@openducktor/contracts";

const SKILL_TOOL_NAMES = new Set(["skill", "Skill"]);

/** The icon of each ODT tool card. A Workflow designer card takes the icon of its editor part. */
const ODT_TOOL_ICONS = {
  "git-pull-request": GitPullRequest,
  workflow: Workflow,
  "workflow-settings": Settings2,
  states: Columns3,
  transitions: Spline,
  buttons: MousePointerClick,
  steps: ListChecks,
  artifacts: FileText,
  roles: Bot,
  autopilot: Radio,
  prompt: MessageSquareText,
  publish: Upload,
  delete: Trash2,
  discard: Undo2,
  availability: Globe,
} as const satisfies Record<OdtToolIconKind, LucideIcon>;

// A running wait shows the running bars, so its icon shows only once it got a reply or ended.
const SESSION_TOOL_ICONS: ReadonlyMap<OdtToolName, LucideIcon> = new Map([
  [ODT_WORKSPACE_DISCOVERY_TOOL_NAME, FolderGit2],
  [ODT_LIST_SESSIONS_TOOL_NAME, Search],
  [ODT_READ_SESSION_TOOL_NAME, FileText],
  [ODT_SEND_SESSION_MESSAGE_TOOL_NAME, Send],
  [ODT_WAIT_SESSION_REPLY_TOOL_NAME, Reply],
]);

/** The icon of a Tool Call. The icon of an ODT tool card wins over the tool type. */
export const toolIcon = (
  meta: Pick<ToolMeta, "tool" | "toolType">,
  odtIcon: OdtToolIconKind | null = null,
): ReactElement => {
  const odtTool = readOdtToolName(meta.tool);
  const SessionToolIcon = odtTool === null ? undefined : SESSION_TOOL_ICONS.get(odtTool);
  if (SessionToolIcon) {
    return <SessionToolIcon className="size-3.5" />;
  }
  if (odtIcon !== null) {
    const Icon = ODT_TOOL_ICONS[odtIcon];
    return <Icon className="size-3.5" />;
  }
  if (SKILL_TOOL_NAMES.has(meta.tool)) {
    return <ScrollText className="size-3.5" />;
  }
  const value = meta.toolType;
  if (value === "read") {
    return <FileText className="size-3.5" />;
  }
  if (value === "bash") {
    return <Terminal className="size-3.5" />;
  }
  if (value === "list") {
    return <Folder className="size-3.5" />;
  }
  if (value === "search") {
    return <Search className="size-3.5" />;
  }
  if (value === "web") {
    return <Globe className="size-3.5" />;
  }
  if (value === "todo") {
    return <ListTodo className="size-3.5" />;
  }
  if (value === "file_edit") {
    return <PencilLine className="size-3.5" />;
  }
  if (value === "question") {
    return <CircleHelp className="size-3.5" />;
  }
  return <Wrench className="size-3.5" />;
};
