import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { buildComputerUsePresentation } from "@openducktor/frontend-core/sessions/messages/agent-chat-tool-presentation";
import { computerUseToolImages } from "@openducktor/frontend-core/sessions/messages/tool-images";
import { MousePointerClick } from "lucide-react";
import { type ReactElement, useMemo } from "react";
import { ActionToolCard, type ActionToolSection } from "./agent-chat-action-tool-card";

type ComputerUseToolMessageProps = {
  meta: ToolMeta;
  messageTimestamp: string;
  timeLabel: string;
};

export const ComputerUseToolMessage = ({
  meta,
  messageTimestamp,
  timeLabel,
}: ComputerUseToolMessageProps): ReactElement => {
  const { actionTitle } = useMemo(() => buildComputerUsePresentation(meta), [meta]);
  const stripImages = computerUseToolImages(meta);
  return (
    <ActionToolCard
      meta={meta}
      messageTimestamp={messageTimestamp}
      timeLabel={timeLabel}
      icon={MousePointerClick}
      label="Computer Use"
      title={actionTitle}
      screenshots={{
        images: stripImages,
        runnerId: null,
        stripLabel: "Computer Use screenshots",
        dialogTitle:
          stripImages.length > 1 ? "Computer Use screenshots" : "Computer Use screenshot",
      }}
      sections={computerUseSections}
    />
  );
};

const computerUseSections = (meta: ToolMeta): ActionToolSection[] => {
  const { code, errorText, outputText } = buildComputerUsePresentation(meta);
  return [
    { label: "JavaScript", text: code },
    { label: "Error", text: errorText, tone: "error" },
    { label: "Output", text: outputText },
  ];
};
