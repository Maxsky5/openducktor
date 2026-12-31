import { runtimeCatalogQueryOptions } from "../../queries/runtime-catalog";
import type { SessionMentionScope } from "../composer/session-mentions";
import { loadDraftFile } from "../../drafts/draft-files";
import { errorMessage } from "../../lib/errors";
import type { ClientConnection } from "../../connection/client-connection";
import { embeddedRunner } from "../../connection/runner-selection";
import { runnersListQueryOptions } from "../../queries/runners";
import type { ReusablePrompt, RunnerWorkspaceRef } from "@openducktor/contracts";
import {
  findCatalogModel,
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
  onInvalidAttachment?: (reason: string) => void;
};

export type AgentChatSendDraftParts = AgentUserMessagePart[] | Promise<AgentUserMessagePart[]>;

/** Stages a picked device file on the host. */
export const createAgentChatSendAttachmentStager =
  (stage: AttachmentStager, runnerId: string | null): StageAgentChatSendAttachment =>
  async (attachment) => {
    if (attachment.file) {
      if (!runnerId) throw new Error("Select an online runner before sending files.");
      try {
        return await stage(attachment.file, runnerId);
      } catch (cause) {
        throw new Error(`Could not upload "${attachment.name}". ${errorMessage(cause)}`, { cause });
      }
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
  onInvalidAttachment,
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
    const first = draft.attachments![0]!;
    if (!supportsAttachments || draftHasSlashCommandSegment(draft)) {
      onInvalidAttachment?.(
        `${first.name} cannot be sent with ${supportsAttachments ? "a slash command" : "this runtime"}. Remove the file or change the message.`,
      );
      return null;
    }

    const attachmentErrors = validateComposerAttachments(
      draft.attachments ?? [],
      modelDescriptor?.attachmentSupport,
    );
    const invalid = draft.attachments?.find((item) => attachmentErrors[item.id]);
    if (invalid) {
      onInvalidAttachment?.(`${invalid.name}: ${attachmentErrors[invalid.id]}`);
      return null;
    }
  }

  if (!draftHasMeaningfulContent(draft)) {
    return null;
  }

  return reusablePromptMessageParts ?? resolveDraftToUserMessageParts(draft, stageAttachment);
};

/**
 * The parts of a draft that the chat shows at once, before its session links resolve and its files
 * upload. Each file keeps the local copy of the draft, so its preview shows.
 */
export const draftToShownParts = ({
  draft,
  literal,
  reusablePrompts,
}: Pick<
  AgentChatSendDraftInput,
  "draft" | "literal" | "reusablePrompts"
>): AgentUserMessagePart[] => {
  const promptParts = literal
    ? null
    : resolveReusablePromptDraftToUserMessageParts(draft, reusablePrompts);
  return [
    ...(promptParts ?? draftToUserMessageParts({ ...draft, attachments: [] })),
    ...(draft.attachments ?? []).map((file): AgentUserMessagePart => {
      const attachment = { ...file, path: file.path ?? "" };
      return { kind: "attachment", attachment };
    }),
  ];
};

type SubmissionScope =
  | (RunnerWorkspaceRef & { workingDirectory: string })
  | { runnerId: string | null };

export function submissionScope(
  runnerId: string | null,
  mentions: SessionMentionScope | null | undefined,
): SubmissionScope {
  const checkout = mentions?.modelCheckout;
  if (!checkout || checkout.runnerId !== runnerId) return { runnerId };
  return {
    runnerId,
    workspaceId: checkout.workspaceId,
    workingDirectory: mentions.workingDirectory ?? checkout.repoPath,
  };
}

/** Restored drafts keep only the model identity. Resolve efforts in the sending checkout. */
async function resolveDraftModelEfforts(
  connection: ClientConnection,
  scope: SubmissionScope,
  draft: OutgoingComposerDraft,
): Promise<OutgoingComposerDraft> {
  if (!draft.segments.some((segment) => segment.kind === "model_mention")) return draft;
  if (!("workspaceId" in scope))
    throw new Error("Select an online checkout before sending model mentions.");
  const segments = await Promise.all(
    draft.segments.map(async (segment) => {
      if (segment.kind !== "model_mention") return segment;
      const { runtimeKind, runtimeProfileId } = segment.target;
      const { models } = await connection.queryClient.ensureQueryData(
        runtimeCatalogQueryOptions(
          {
            ...scope,
            runtimeKind,
            runtimeProfileId,
          },
          (ref) => connection.host.client.agentRuntimeLoadCatalog(ref),
        ),
      );
      if (models?.status === "failed") throw new Error(models.message);
      const model = findCatalogModel(models?.catalog, segment.target);
      if (!model)
        throw new Error(
          `Model “${segment.target.modelId}” is unavailable. Type @ to choose an enabled model.`,
        );
      return { ...segment, target: { ...segment.target, efforts: model.variants } };
    }),
  );
  return { ...draft, segments };
}

/** Resolve every device reference before starting the first upload. */
export async function prepareSubmissionDraft(
  connection: ClientConnection,
  scope: SubmissionScope,
  input: OutgoingComposerDraft,
): Promise<OutgoingComposerDraft> {
  const { runnerId } = scope;
  const draft = await resolveDraftModelEfforts(connection, scope, input);
  if (!draft.attachments?.length) return draft;
  const attachments = await Promise.all(
    draft.attachments.map(async (attachment) => {
      if (attachment.path) {
        if (attachment.legacyPath) {
          const runners = await connection.queryClient.ensureQueryData(runnersListQueryOptions());
          if (!runnerId || embeddedRunner(runners)?.runnerId !== runnerId) {
            throw new Error(
              `"${attachment.name}" belongs to the original runner. Choose that runner or add the file again.`,
            );
          }
        }
        return attachment;
      }
      const file = await loadDraftFile(attachment);
      const { source: _source, deviceFileId: _id, ...metadata } = attachment;
      return { ...metadata, file };
    }),
  );
  return { ...draft, attachments };
}
