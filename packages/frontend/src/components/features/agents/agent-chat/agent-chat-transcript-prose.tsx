import type { ReactElement, ReactNode } from "react";
import { cn } from "@/lib/utils";

type AgentChatTranscriptProseProps = {
  children: ReactNode;
  className?: string;
};

export const AgentChatTranscriptProse = ({
  children,
  className,
}: AgentChatTranscriptProseProps): ReactElement => (
  <p className={cn("whitespace-pre-wrap break-words", className)}>{children}</p>
);
