import { useChatFileLinks } from "./agent-chat-file-link-context";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { embeddedRunner } from "@openducktor/frontend-core/connection/runner-selection";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import type { AgentChatComposerAttachment } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { AgentAttachmentReference } from "@openducktor/core";
import { useState } from "react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { resolveLocalAttachmentPreview, toBrowserFile } from "@/lib/local-attachment-files";
import { useFileUrl } from "@/lib/use-file-url";
import { useResourceSource } from "@/lib/use-resource-source";
import { isPreviewableAttachmentKind } from "@openducktor/frontend-core/drafts/agent-chat-attachments";
import { useShellPlatform } from "@/lib/shell-platform";
import type { DeviceFileReference } from "@openducktor/frontend-core/platform/device-file";

export type AgentChatAttachmentPreviewTarget = Pick<
  AgentChatComposerAttachment,
  "source" | "deviceFileId" | "legacyPath"
> & {
  id: string;
  name: string;
  kind: AgentAttachmentReference["kind"];
  mime?: string | undefined;
  path?: string;
  file?: DeviceFileReference;
  localPreviewAvailable?: boolean | undefined;
  stagedPath?: string | undefined;
};

export type AgentChatAttachmentPreviewState = {
  dialogOpen: boolean;
  setDialogOpen: (open: boolean) => void;
  resolvedPreviewSrc: string | null;
  effectiveError: string | null;
  isResolvingPreview: boolean;
  previewable: boolean;
  requestPreviewOpen: () => string | null;
  markPreviewUnavailable: (failingSrc?: string) => void;
};

type PreviewFailure = { id: string; src: string | null; message: string };

/** The file on this device: of the draft, or behind the uploaded copy that the message names. */
function useLocalFile(attachment: AgentChatAttachmentPreviewTarget): DeviceFileReference | null {
  const { stagedFiles } = useClientConnection();
  const runnerId = useChatFileLinks()?.runnerId;
  if (attachment.file) return attachment.file;
  return runnerId ? stagedFiles.localFile(runnerId, attachment) : null;
}

function useAttachmentSource(attachment: AgentChatAttachmentPreviewTarget, previewable: boolean) {
  const { resolveLocalAttachmentPreview: readPreview } = useShellPlatform();
  const owner = useChatFileLinks();
  const runners = useRunners().data;
  const runnerId = attachment.legacyPath
    ? (embeddedRunner(runners)?.runnerId ?? null)
    : (owner?.runnerId ?? null);
  const source = attachment.source;
  return useResourceSource(
    source
      ? ["device-attachment", source.draftKey, attachment.deviceFileId!]
      : ["attachment-preview", runnerId ?? "", attachment.path ?? ""],
    !previewable
      ? undefined
      : source
        ? async () => ({ kind: "blob", blob: toBrowserFile(await source.read()) })
        : attachment.path
          ? (signal) =>
              resolveLocalAttachmentPreview(runnerId, attachment.path!, signal, readPreview)
          : undefined,
  );
}

export const useAgentChatAttachmentPreview = ({
  attachment,
  externalError,
}: {
  attachment: AgentChatAttachmentPreviewTarget;
  externalError?: string | null;
}): AgentChatAttachmentPreviewState => {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [failure, setFailure] = useState<PreviewFailure | null>(null);
  const file = useLocalFile(attachment);
  const previewable =
    isPreviewableAttachmentKind(attachment.kind) && attachment.localPreviewAvailable !== false;
  const fileSrc = useFileUrl(file && previewable ? toBrowserFile(file) : null);
  const resource = useAttachmentSource(attachment, previewable && !file);
  const { src: resolvedPreviewSrc, error: previewError } = previewSource(
    attachment,
    previewable,
    file ? fileSrc : resource.src,
    resource.error ? errorMessage(resource.error) : null,
    failure,
  );
  const markPreviewUnavailable = (failingSrc?: string): void => {
    if (failingSrc && resolvedPreviewSrc && failingSrc !== resolvedPreviewSrc) return;
    setFailure({
      id: attachment.id,
      src: resolvedPreviewSrc,
      message: readAttachmentPreviewLoadFailureMessage(attachment.name),
    });
    setDialogOpen(false);
  };
  const isResolvingPreview =
    previewable && (file ? resolvedPreviewSrc === null : resource.isLoading);
  const showResolvedPreview = Boolean(resolvedPreviewSrc) && !previewError;
  const requestPreviewOpen = (): string | null => {
    if (isResolvingPreview) return null;
    if (showResolvedPreview) {
      setDialogOpen(true);
      return null;
    }
    return (
      previewError ??
      "The attachment preview is not available because the local file could not be resolved."
    );
  };
  return {
    dialogOpen,
    setDialogOpen,
    resolvedPreviewSrc: previewError ? null : resolvedPreviewSrc,
    effectiveError: externalError ?? previewError,
    isResolvingPreview,
    previewable,
    requestPreviewOpen,
    markPreviewUnavailable,
  };
};

export const readAttachmentPreviewLoadFailureMessage = (attachmentName: string): string =>
  `Attachment preview is unavailable because "${attachmentName}" could not be read from its original local path.`;

function previewSource(
  attachment: AgentChatAttachmentPreviewTarget,
  previewable: boolean,
  source: string | null,
  sourceError: string | null,
  failure: PreviewFailure | null,
) {
  const src = previewable ? source : null;
  let error = sourceError;
  if (previewable && !attachment.file && !attachment.source && !attachment.path)
    error = "Attachment preview is unavailable because the local file path is missing.";
  if (failure?.id === attachment.id && failure.src === src) error = failure.message;
  return { src, error };
}
