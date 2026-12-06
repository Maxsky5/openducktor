import { readDesignerToolWorkflowId } from "@openducktor/frontend-core/sessions/messages/designer-tool-call";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { readOdtWorkflowsToolCallName } from "@openducktor/frontend-core/sessions/messages/odt-tool-call";
import { ArrowRight } from "lucide-react";
import type { ReactElement } from "react";
import { useLocation, useNavigate } from "react-router";
import { Button } from "@/components/ui/button";
import { workflowPath } from "@/features/workflows/workflow-routes";
import { useEditorChatStore } from "@/features/workflows/editor/chat/editor-chat-store";
import { useChatWorkspaceSession } from "./agent-chat-workspace-session-context";

/**
 * Opens the workflow that a completed Workflow designer call changed, with the session of the
 * call in the chat of the editor, as the artifact cards open their artifact. The editor of that
 * workflow shows no button, because it shows the change.
 */
export function DesignerToolOpenAction({ meta }: { meta: ToolMeta }): ReactElement | null {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const editorChat = useEditorChatStore();
  const session = useChatWorkspaceSession();
  const tool = readOdtWorkflowsToolCallName(meta.tool);
  const workflowId = tool === null ? null : readDesignerToolWorkflowId(tool, meta);
  if (session === null || workflowId === null || pathname === workflowPath(workflowId)) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      aria-label={`Open workflow ${workflowId}`}
      onClick={() => {
        editorChat.getState().openSession(session.workspaceId, session.sessionId);
        navigate(workflowPath(workflowId));
      }}
    >
      Open
      <ArrowRight aria-hidden="true" data-icon="inline-end" />
    </Button>
  );
}
