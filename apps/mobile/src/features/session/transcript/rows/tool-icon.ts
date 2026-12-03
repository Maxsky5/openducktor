import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import type { OdtToolIconKind } from "@openducktor/frontend-core/sessions/messages/odt-tool-call";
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

/**
 * The desktop `toolIcon`: the icon of a Tool Call from the tool type that the runtime reports.
 * The icon of an ODT tool card wins over the tool type.
 */
export const toolIcon = (
  meta: Pick<ToolMeta, "tool" | "toolType">,
  odtIcon: OdtToolIconKind | null = null,
): IconName => {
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
