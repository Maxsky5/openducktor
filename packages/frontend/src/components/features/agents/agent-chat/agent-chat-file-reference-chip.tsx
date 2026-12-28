import type { AgentFileSearchResultKind } from "@openducktor/core";
import type { ReactElement } from "react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  AGENT_CHAT_FILE_REFERENCE_CHIP_BASE_CLASS_NAME,
  AGENT_CHAT_FILE_REFERENCE_CHIP_ICON_CLASS_NAME,
  AGENT_CHAT_FILE_REFERENCE_CHIP_LABEL_CLASS_NAME,
} from "./agent-chat-file-reference-chip-classnames";
import { AgentChatFileReferenceIcon } from "./agent-chat-file-reference-icon";

export type AgentChatFileReferenceChipFile = {
  path: string;
  name: string;
  kind: AgentFileSearchResultKind;
};

export function AgentChatFileReferenceChip({
  file,
  className,
}: {
  file: AgentChatFileReferenceChipFile;
  className: string;
}): ReactElement {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge
            variant="secondary"
            className={cn(AGENT_CHAT_FILE_REFERENCE_CHIP_BASE_CLASS_NAME, "max-w-full", className)}
            title={file.path}
          >
            <span className={AGENT_CHAT_FILE_REFERENCE_CHIP_ICON_CLASS_NAME}>
              <AgentChatFileReferenceIcon kind={file.kind} path={file.path} />
            </span>
            <span className={AGENT_CHAT_FILE_REFERENCE_CHIP_LABEL_CLASS_NAME}>{file.name}</span>
          </Badge>
        </TooltipTrigger>
        <TooltipContent side="top">
          <p>{file.path}</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
