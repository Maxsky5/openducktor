import {
  ODT_LIST_SESSIONS_TOOL_NAME,
  ODT_WORKSPACE_DISCOVERY_TOOL_NAME,
  ODT_READ_SESSION_TOOL_NAME,
  ODT_ROUTINE_TOOL_NAMES,
  ODT_SEND_SESSION_MESSAGE_TOOL_NAME,
  ODT_WAIT_SESSION_REPLY_TOOL_NAME,
  type OdtToolName,
} from "@openducktor/contracts";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  type OdtToolIconKind,
  readOdtToolName,
} from "@openducktor/frontend-core/sessions/messages/odt-tool-call";
import type { IconName } from "@/ui/icon";

/** The desktop icons: a Workflow designer card takes the icon of its editor part. */
const ODT_TOOL_ICONS = {
  "git-pull-request": "git-pull-request",
  workflow: "workflow",
  "workflow-settings": "settings-2",
  states: "columns-3",
  transitions: "spline",
  buttons: "mouse-pointer-click",
  steps: "list-checks",
  artifacts: "file-text",
  roles: "bot",
  autopilot: "radio",
  prompt: "message-square-text",
  publish: "upload",
  delete: "trash-2",
  discard: "undo-2",
  availability: "globe",
} as const satisfies Record<OdtToolIconKind, IconName>;

// A running wait shows the running bars, so its icon shows only once it got a reply or ended.
const SESSION_TOOL_ICONS: ReadonlyMap<OdtToolName, IconName> = new Map([
  [ODT_WORKSPACE_DISCOVERY_TOOL_NAME, "folder-git-2"],
  ...ODT_ROUTINE_TOOL_NAMES.map((name) => [name, "calendar-clock"] as const),
  [ODT_LIST_SESSIONS_TOOL_NAME, "search"],
  [ODT_READ_SESSION_TOOL_NAME, "file-text"],
  [ODT_SEND_SESSION_MESSAGE_TOOL_NAME, "send"],
  [ODT_WAIT_SESSION_REPLY_TOOL_NAME, "reply"],
]);

/**
 * The desktop `toolIcon`: the icon of a Tool Call from the tool type that the runtime reports.
 * A session tool has its own icon. The icon of an ODT tool card wins over the tool type.
 */
export const toolIcon = (
  meta: Pick<ToolMeta, "tool" | "toolType">,
  odtIcon: OdtToolIconKind | null = null,
): IconName => {
  const odtTool = readOdtToolName(meta.tool);
  const sessionToolIcon = odtTool === null ? undefined : SESSION_TOOL_ICONS.get(odtTool);
  if (sessionToolIcon) return sessionToolIcon;
  if (odtIcon) return ODT_TOOL_ICONS[odtIcon];
  switch (meta.toolType) {
    case "read":
      return "file-text";
    case "bash":
      return "terminal";
    case "list":
      return "folder";
    case "search":
      return "search";
    case "web":
      return "globe";
    case "todo":
      return "list-todo";
    case "file_edit":
      return "pencil-line";
    case "question":
      return "circle-help";
    default:
      return meta.tool.trim().toLowerCase() === "skill" ? "scroll-text" : "wrench";
  }
};
