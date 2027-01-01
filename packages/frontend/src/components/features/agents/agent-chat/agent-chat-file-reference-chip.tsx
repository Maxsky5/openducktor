import type { AgentFileSearchResultKind } from "@openducktor/core";
import type { ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ChatChipContent } from "./agent-chat-chip";
import { chatChipClassName } from "./agent-chat-chip-tone";
import { AgentChatFileReferenceIcon } from "./agent-chat-file-reference-icon";

type AgentChatFileReferenceChipFile = {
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
          <span className={chatChipClassName("file", className)} title={file.path}>
            <ChatChipContent
              tone="file"
              icon={<AgentChatFileReferenceIcon kind={file.kind} path={file.path} />}
              label={file.name}
            />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">
          <p>{file.path}</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
