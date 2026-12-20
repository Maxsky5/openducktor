import { extractRasterDataUriMime, isRasterToolImageMime } from "@openducktor/core";
import type { AgentChatMessage } from "../../../types/agent-orchestrator";
import { toToolMessageId } from "./chat-message-ids";
import { applyPreferredMessageTimestamp } from "./message-timestamp";

type ToolMessageMeta = Extract<NonNullable<AgentChatMessage["meta"]>, { kind: "tool" }>;

const hasDeferredResultContentImages = (resultContent: ToolMessageMeta["resultContent"]): boolean =>
  resultContent?.some(
    (item) =>
      item.kind === "file" &&
      !item.file.unavailableReason &&
      !item.file.uri &&
      !item.file.downloadUri &&
      item.file.mime !== undefined &&
      isRasterToolImageMime(item.file.mime),
  ) ?? false;

const hasInlineResultContentImages = (resultContent: ToolMessageMeta["resultContent"]): boolean =>
  resultContent?.some(
    (item) =>
      item.kind === "file" &&
      !item.file.unavailableReason &&
      (item.file.uri !== undefined || item.file.downloadUri !== undefined) &&
      (item.file.mime !== undefined
        ? isRasterToolImageMime(item.file.mime)
        : extractRasterDataUriMime(item.file.downloadUri) !== null ||
          extractRasterDataUriMime(item.file.uri) !== null),
  ) ?? false;

type ScopedPartId = {
  messageId: string;
  partKey: string;
};

type ToolStatus = "pending" | "running" | "completed" | "error";

const parseScopedPartId = (id: string, prefix: string): ScopedPartId | null => {
  if (!id.startsWith(prefix)) {
    return null;
  }

  const scopedId = id.slice(prefix.length);
  const separatorIndex = scopedId.lastIndexOf(":");
  if (separatorIndex <= 0 || separatorIndex >= scopedId.length - 1) {
    return null;
  }

  return {
    messageId: scopedId.slice(0, separatorIndex),
    partKey: scopedId.slice(separatorIndex + 1),
  };
};

const parseToolScopedPartId = (id: string) => parseScopedPartId(id, "tool:");

const isTerminalToolStatus = (status: ToolStatus) => status === "completed" || status === "error";

const toolStatusRank = (status: ToolStatus): number => {
  switch (status) {
    case "pending":
      return 0;
    case "running":
      return 1;
    case "completed":
    case "error":
      return 2;
  }
};

const trimToolCallId = (callId: string | undefined): string => callId?.trim() ?? "";

const shouldPreserveCurrentToolMessage = (
  loadedStatus: ToolStatus,
  currentStatus: ToolStatus,
): boolean => {
  const loadedTerminal = isTerminalToolStatus(loadedStatus);
  const currentTerminal = isTerminalToolStatus(currentStatus);

  if (loadedTerminal !== currentTerminal) {
    return currentTerminal;
  }
  if (!loadedTerminal && !currentTerminal) {
    return toolStatusRank(currentStatus) >= toolStatusRank(loadedStatus);
  }

  return false;
};

const preserveCurrentToolWithLoadedIdentity = (
  loadedMessage: AgentChatMessage,
  currentMessage: AgentChatMessage,
): AgentChatMessage => {
  if (loadedMessage.meta?.kind !== "tool" || currentMessage.meta?.kind !== "tool") {
    return currentMessage;
  }

  const scopedId = parseToolScopedPartId(loadedMessage.id);
  if (scopedId === null) {
    return currentMessage;
  }

  const loadedCallId = trimToolCallId(loadedMessage.meta.callId);
  const currentCallId = trimToolCallId(currentMessage.meta.callId);
  const canonicalCallId = loadedCallId || currentCallId;
  const idInput: Parameters<typeof toToolMessageId>[0] = {
    messageId: scopedId.messageId,
    partId: loadedMessage.meta.partId,
  };
  if (canonicalCallId) {
    idInput.callId = canonicalCallId;
  }
  const canonicalId = toToolMessageId(idInput);

  return {
    ...currentMessage,
    id: canonicalId,
    meta: {
      ...currentMessage.meta,
      callId: canonicalCallId,
    },
  };
};

export const mergeToolMessages = (
  loadedMessage: AgentChatMessage,
  currentMessage: AgentChatMessage,
): AgentChatMessage => {
  if (loadedMessage.meta?.kind !== "tool" || currentMessage.meta?.kind !== "tool") {
    return currentMessage;
  }

  if (shouldPreserveCurrentToolMessage(loadedMessage.meta.status, currentMessage.meta.status)) {
    return applyPreferredMessageTimestamp(
      preserveCurrentToolWithLoadedIdentity(loadedMessage, currentMessage),
      currentMessage,
      loadedMessage,
    );
  }

  const loadedOmitted = loadedMessage.meta.detailsOmitted;
  const preserveStrippedCurrentDetails =
    loadedOmitted !== undefined && loadedMessage.meta.status === currentMessage.meta.status;

  const nextMeta = { ...currentMessage.meta, ...loadedMessage.meta };
  if (preserveStrippedCurrentDetails) {
    let remainingInputOmitted = loadedOmitted.input === true;
    let remainingOutputOmitted = loadedOmitted.output === true;
    if (
      remainingInputOmitted &&
      currentMessage.meta.detailsOmitted?.input !== true &&
      (loadedMessage.meta.toolType === "file_edit" ||
        loadedMessage.meta.toolType === "computer_use")
    ) {
      if (currentMessage.meta.input !== undefined) nextMeta.input = currentMessage.meta.input;
      if (currentMessage.meta.computerUse !== undefined) {
        nextMeta.computerUse = currentMessage.meta.computerUse;
      }
      remainingInputOmitted = false;
    }
    if (remainingOutputOmitted) {
      const strippedFileDiffs =
        (loadedMessage.meta.fileDiffs?.every((entry) => entry.diff.length === 0) ?? false) &&
        (currentMessage.meta.fileDiffs?.some((entry) => entry.diff.length > 0) ?? false);
      if (strippedFileDiffs && currentMessage.meta.fileDiffs !== undefined) {
        nextMeta.fileDiffs = currentMessage.meta.fileDiffs;
      }
      const strippedFileContent =
        (loadedMessage.meta.fileContent?.every((entry) => entry.content.length === 0) ?? false) &&
        (currentMessage.meta.fileContent?.some((entry) => entry.content.length > 0) ?? false);
      if (strippedFileContent && currentMessage.meta.fileContent !== undefined) {
        nextMeta.fileContent = currentMessage.meta.fileContent;
      }
      const strippedComputerUseImages =
        loadedMessage.meta.computerUse?.images === undefined &&
        (loadedMessage.meta.computerUse?.omittedImages?.length ?? 0) > 0 &&
        (currentMessage.meta.computerUse?.images?.length ?? 0) > 0;
      if (strippedComputerUseImages && currentMessage.meta.computerUse !== undefined) {
        nextMeta.computerUse = currentMessage.meta.computerUse;
      }
      const strippedResultContentImages =
        hasDeferredResultContentImages(loadedMessage.meta.resultContent) &&
        !hasDeferredResultContentImages(currentMessage.meta.resultContent) &&
        hasInlineResultContentImages(currentMessage.meta.resultContent);
      if (strippedResultContentImages && currentMessage.meta.resultContent !== undefined) {
        nextMeta.resultContent = currentMessage.meta.resultContent;
      }
      // Only clear detailsOmitted.output when loaded history omitted output completely or stripped
      // rich compact payloads, never when loaded history replaced output with a truncated string
      // or left deferred image placeholders un-restored.
      const loadedReplacedOutputWithTruncatedText =
        (loadedMessage.meta.output !== undefined && loadedMessage.meta.output.length > 0) ||
        (loadedMessage.meta.error !== undefined && loadedMessage.meta.error.length > 0);
      const stillHasOmittedOutputFields =
        hasDeferredResultContentImages(nextMeta.resultContent) ||
        (nextMeta.computerUse?.images === undefined &&
          (nextMeta.computerUse?.omittedImages?.length ?? 0) > 0) ||
        (!strippedFileDiffs &&
          (nextMeta.fileDiffs?.some((entry) => entry.diff.length === 0) ?? false) &&
          currentMessage.meta.fileDiffs === undefined) ||
        (!strippedFileContent &&
          (nextMeta.fileContent?.some((entry) => entry.content.length === 0) ?? false) &&
          currentMessage.meta.fileContent === undefined);
      if (
        currentMessage.meta.detailsOmitted?.output !== true &&
        !loadedReplacedOutputWithTruncatedText &&
        !stillHasOmittedOutputFields &&
        (strippedFileDiffs ||
          strippedFileContent ||
          strippedComputerUseImages ||
          strippedResultContentImages ||
          (loadedMessage.meta.output === undefined && currentMessage.meta.output !== undefined))
      ) {
        remainingOutputOmitted = false;
      }
    }
    if (!remainingInputOmitted && !remainingOutputOmitted) {
      delete nextMeta.detailsOmitted;
    } else {
      const nextOmitted: NonNullable<typeof nextMeta.detailsOmitted> = {};
      if (remainingInputOmitted) nextOmitted.input = true;
      if (remainingOutputOmitted) nextOmitted.output = true;
      nextMeta.detailsOmitted = nextOmitted;
    }
  }
  // History often omits execution timing and rich tool output that live events supplied.
  if (nextMeta.status !== "error") delete nextMeta.error;
  if (nextMeta.status === "error") delete nextMeta.output;
  // Only the loaded history says whether its details are cut.
  if (!loadedMessage.meta.detailsOmitted) delete nextMeta.detailsOmitted;

  return applyPreferredMessageTimestamp(
    {
      ...loadedMessage,
      meta: nextMeta,
    },
    loadedMessage,
    currentMessage,
  );
};

export const matchesLoadedTool = (
  loadedMessage: AgentChatMessage,
  candidate: AgentChatMessage,
): boolean => {
  if (loadedMessage.meta?.kind !== "tool" || candidate.meta?.kind !== "tool") {
    return false;
  }
  if (candidate.id === loadedMessage.id) {
    return false;
  }
  if (loadedMessage.meta.tool !== candidate.meta.tool) {
    return false;
  }

  const loadedCallId = trimToolCallId(loadedMessage.meta.callId);
  const candidateCallId = trimToolCallId(candidate.meta.callId);
  if (loadedCallId.length > 0 && candidateCallId.length > 0) {
    return loadedCallId === candidateCallId;
  }

  const loadedScopedId = parseToolScopedPartId(loadedMessage.id);
  const candidateScopedId = parseToolScopedPartId(candidate.id);
  if (
    loadedScopedId === null ||
    candidateScopedId === null ||
    loadedScopedId.messageId !== candidateScopedId.messageId
  ) {
    return false;
  }

  return loadedMessage.meta.partId === candidate.meta.partId;
};

export type ToolMessageMatchKeys = {
  callId: string;
  partKey: string | null;
};

/**
 * Index keys that cover every match `matchesLoadedTool` can accept for this message.
 * `callId` covers the shared-call-id branch. `partKey` covers the scoped-part fallback.
 */
export const toolMessageMatchKeys = (message: AgentChatMessage): ToolMessageMatchKeys | null => {
  if (message.meta?.kind !== "tool") {
    return null;
  }
  const scopedId = parseToolScopedPartId(message.id);
  return {
    callId: trimToolCallId(message.meta.callId),
    partKey: scopedId === null ? null : `${scopedId.messageId}\u0000${message.meta.partId}`,
  };
};
