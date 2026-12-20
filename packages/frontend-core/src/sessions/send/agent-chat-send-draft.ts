import type { ReusablePrompt } from "@openducktor/contracts";
import {
  serializeAgentUserMessagePartsToText,
  type AgentModelCatalog,
  type AgentUserMessagePart,
} from "@openducktor/core";
import { validateComposerAttachments } from "../../drafts/agent-chat-attachments";
import {
  type AgentChatComposerAttachment,
  type OutgoingComposerDraft,
  draftHasSlashCommandSegment,
} from "../../drafts/agent-chat-composer-draft";
import {
  draftHasMeaningfulContent,
  draftToUserMessageParts,
  resolveDraftToUserMessageParts,
} from "../../drafts/agent-chat-composer-message-parts";
import { resolveReusablePromptDraftToUserMessageParts } from "./agent-chat-reusable-prompts";
import type { AttachmentStager } from "../../platform/device-file";

export type StageAgentChatSendAttachment = (
  attachment: AgentChatComposerAttachment,
) => Promise<string>;

export type AgentChatSendDraftInput = {
  draft: OutgoingComposerDraft;
  literal?: boolean;
  reusablePrompts: ReusablePrompt[];
  /** The model that checks the attachments: the turn model for a steer, else the selected one. */
  modelDescriptor: AgentModelCatalog["models"][number] | null | undefined;
  supportsAttachments: boolean;
  stageAttachment: StageAgentChatSendAttachment;
};

export type AgentChatSendDraftParts = AgentUserMessagePart[] | Promise<AgentUserMessagePart[]>;

/** Stages a picked device file on the host, or keeps the host path that a draft already has. */
export const createAgentChatSendAttachmentStager =
  (stage: AttachmentStager): StageAgentChatSendAttachment =>
  async (attachment) => {
    if (attachment.file) {
      return stage(attachment.file);
    }
    if (attachment.path) {
      return attachment.path;
    }
    throw new Error(`Attachment "${attachment.name}" is missing local file data.`);
  };

/**
 * The message parts of a draft, or null when the draft cannot be sent. A composer with session
 * mentions resolves the session references of the draft first, with
 * `resolveDraftSessionReferences`.
 */
export const resolveAgentChatSendDraftParts = ({
  draft,
  literal,
  reusablePrompts,
  modelDescriptor,
  supportsAttachments,
  stageAttachment,
}: AgentChatSendDraftInput): AgentChatSendDraftParts | null => {
  if (literal) {
    if (draft.attachments?.length)
      throw new Error(
        "Subagents accept plain text. Include a path or excerpt instead of an attachment.",
      );
    if (!draftHasMeaningfulContent(draft)) return null;
    const parts = draftToUserMessageParts(draft);
    return parts.every((part) => part.kind === "text")
      ? parts
      : [{ kind: "text", text: serializeAgentUserMessagePartsToText(parts) }];
  }
  const reusablePromptMessageParts = resolveReusablePromptDraftToUserMessageParts(
    draft,
    reusablePrompts,
  );

  if ((draft.attachments ?? []).length > 0) {
    if (!supportsAttachments) {
      return null;
    }
    if (draftHasSlashCommandSegment(draft)) {
      return null;
    }

    const attachmentErrors = validateComposerAttachments(
      draft.attachments ?? [],
      modelDescriptor?.attachmentSupport,
    );
    if (Object.keys(attachmentErrors).length > 0) {
      return null;
    }
  }

  if (!draftHasMeaningfulContent(draft)) {
    return null;
  }

  return (
    reusablePromptMessageParts ??
    resolveDraftToUserMessageParts(draft, async (attachment) => stageAttachment(attachment))
  );
};
