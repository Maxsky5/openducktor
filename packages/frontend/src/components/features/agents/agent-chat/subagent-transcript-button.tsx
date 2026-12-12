import { Eye } from "lucide-react";
import type { MouseEvent, ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { SubagentMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { use } from "react";
import {
  nativeRow,
  OpenSubagentContext,
  type NativeRow,
} from "@/features/session-panels/session-child-rows";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";

type SubagentTranscriptButtonProps = {
  parentSession: AgentSessionTranscriptTarget | null;
  meta: SubagentMeta;
  className?: string;
  onOpenTranscript?: (request: NativeRow) => void;
};

export function SubagentTranscriptButton({
  parentSession,
  meta,
  className,
  onOpenTranscript,
}: SubagentTranscriptButtonProps): ReactElement | null {
  const openTranscript = onOpenTranscript ?? use(OpenSubagentContext);
  const runtime = meta.sourceSession ?? parentSession;
  if (!runtime || !openTranscript) return null;
  const row = nativeRow(meta, runtime);
  if (!row.target) return null;
  const handleOpen = (event: MouseEvent<HTMLButtonElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    openTranscript(row);
  };

  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      className={cn("shrink-0", className)}
      aria-label="View subagent session"
      title="View subagent session"
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={handleOpen}
    >
      <Eye className="size-3.5" />
      <span>Subagent session</span>
    </Button>
  );
}
