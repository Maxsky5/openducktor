import { type ReactNode, useMemo } from "react";
import type { AgentToolResultContent } from "@openducktor/contracts";
import { toolResultContentEntries } from "@openducktor/frontend-core/sessions/messages/agent-chat-tool-presentation";
import { AgentNativeFileReferenceView } from "./agent-native-file-reference";

type AgentToolResultContentViewProps = {
  content?: AgentToolResultContent[] | undefined;
  output?: string | undefined;
};

export function AgentToolResultContentView({
  content,
  output,
}: AgentToolResultContentViewProps): ReactNode {
  const entries = useMemo(() => toolResultContentEntries(content, output), [content, output]);
  return entries.map(({ value, key }) =>
    value.kind === "text" ? (
      <pre key={key} className="overflow-x-auto whitespace-pre-wrap">
        {value.text}
      </pre>
    ) : (
      <AgentNativeFileReferenceView key={key} file={value.file} />
    ),
  );
}
