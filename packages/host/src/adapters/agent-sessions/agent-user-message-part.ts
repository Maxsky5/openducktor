import type { AgentSessionUserMessagePart } from "@openducktor/contracts";
import type { AgentUserMessagePart } from "@openducktor/core";

/** Converts a control message part to the core part, which does not accept an undefined MIME type. */
export const toAgentUserMessagePart = (part: AgentSessionUserMessagePart): AgentUserMessagePart => {
  if (part.kind !== "attachment") {
    return part;
  }
  const { mime, ...attachment } = part.attachment;
  return {
    kind: "attachment",
    attachment: mime === undefined ? attachment : { ...attachment, mime },
  };
};
