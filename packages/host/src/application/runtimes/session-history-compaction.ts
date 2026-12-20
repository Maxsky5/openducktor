import {
  isOdtBrowserToolName,
  isOdtWorkflowDesignerReadOnlyToolName,
  ODT_HTML_PREVIEW_TOOL_NAME,
  ODT_LIST_SESSIONS_TOOL_NAME,
  ODT_READ_SESSION_TOOL_NAME,
  ODT_SEND_SESSION_MESSAGE_TOOL_NAME,
  ODT_WAIT_SESSION_REPLY_TOOL_NAME,
  ODT_WORKSPACE_DISCOVERY_TOOL_NAME,
  type OdtToolName,
  type AgentToolPart,
  type AgentToolResultContent,
} from "@openducktor/contracts";
import {
  readOdtToolName,
  readOdtWorkflowsToolCallName,
  type AgentSessionHistoryMessage,
} from "@openducktor/core";
import {
  COMPACT_TOOL_STRING_LENGTH,
  compactBrowserOutput,
  compactErrorText,
  compactResultFile,
  compactToolInput,
  extractDeferredRasterFiles,
  isRasterImageFile,
  pruneToolMetadata,
} from "./session-history-tool-values";

const COMPACT_SUBAGENT_TEXT_LENGTH = 512;
const COMPACT_COMPUTER_USE_CODE_PREVIEW = 128;
const COMPACT_COMPUTER_USE_OUTPUT_PREVIEW = 200;
const COMPACT_WHOLE_OUTPUT_MAX_LENGTH = 128 * 1024;

const COMPACT_WHOLE_TOOL_TYPES = new Set<AgentToolPart["toolType"]>(["question", "todo"]);

const COMPACT_WHOLE_OUTPUT_ODT_TOOLS = new Set<OdtToolName>([
  "odt_search_tasks",
  "odt_create_task",
  "odt_start_subagent",
  "odt_update_task",
  "odt_set_task_artifact",
  "odt_set_pull_request",
  ODT_HTML_PREVIEW_TOOL_NAME,
  ODT_SEND_SESSION_MESSAGE_TOOL_NAME,
  ODT_WAIT_SESSION_REPLY_TOOL_NAME,
  ODT_LIST_SESSIONS_TOOL_NAME,
  ODT_WORKSPACE_DISCOVERY_TOOL_NAME,
  ODT_READ_SESSION_TOOL_NAME,
]);

const OUTPUT_IGNORED_TOOL_NAMES = new Set([
  "read",
  "glob",
  "grep",
  "find",
  "search",
  "list",
  "ls",
  "distill",
]);

const FILE_EDIT_OMITTED_INPUT_KEYS = new Set([
  "old_string",
  "new_string",
  "oldString",
  "newString",
  "content",
  "patch",
  "edits",
  "changes",
  "new_source",
  "file_text",
  "diff",
]);

const isDesignerMutationTool = (tool: string): boolean => {
  const resolved = readOdtWorkflowsToolCallName(tool);
  return resolved !== null && !isOdtWorkflowDesignerReadOnlyToolName(resolved);
};

const isFailedToolPart = (part: AgentToolPart): boolean => {
  if (part.status === "error") return true;
  const exit = part.metadata?.exit;
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validated metadata value.
  return typeof exit === "number" && exit !== 0;
};

const hasBashSummarySource = (part: AgentToolPart): boolean => {
  const command = part.input?.command;
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validated JSON value.
  if (typeof command === "string" && command.trim().length > 0) return true;
  if (part.preview && part.preview.trim().length > 0) return true;
  if (part.title && part.title.trim().length > 0) return true;
  return false;
};

const applyDetailsOmitted = (
  part: AgentToolPart,
  inputCut: boolean,
  outputCut: boolean,
): AgentToolPart => {
  if (!inputCut && !outputCut) {
    delete part.detailsOmitted;
    return part;
  }
  const omitted: NonNullable<AgentToolPart["detailsOmitted"]> = {};
  if (inputCut) omitted.input = true;
  if (outputCut) omitted.output = true;
  part.detailsOmitted = omitted;
  return part;
};

const applyDeferredResultFiles = (
  part: AgentToolPart,
  result: AgentToolPart,
  markOutputCut: () => void,
): void => {
  const deferredFiles = extractDeferredRasterFiles(part.resultContent, markOutputCut);
  if (deferredFiles) result.resultContent = deferredFiles;
  else delete result.resultContent;
};

const compactFailedOutput = (
  part: AgentToolPart,
  result: AgentToolPart,
  markOutputCut: () => void,
): void => {
  if (part.error !== undefined && part.error.trim().length > 0) {
    result.error = compactErrorText(part.error, markOutputCut);
    if (part.output !== undefined && part.output.length > 0) markOutputCut();
    delete result.output;
  } else if (part.output !== undefined && part.output.trim().length > 0) {
    result.output = compactErrorText(part.output, markOutputCut);
  }
  applyDeferredResultFiles(part, result, markOutputCut);
};

const compactFileEditPart = (
  part: AgentToolPart,
  result: AgentToolPart,
  failed: boolean,
  markInputCut: () => void,
  markOutputCut: () => void,
): void => {
  if (part.fileDiffs) {
    result.fileDiffs = part.fileDiffs.map((entry) => {
      if (entry.diff.length === 0) return entry;
      markOutputCut();
      return { ...entry, diff: "" };
    });
  }
  if (part.fileChanges) {
    result.fileChanges = part.fileChanges.map((entry) => {
      if (entry.diff.length === 0) return entry;
      markOutputCut();
      return { ...entry, diff: "" };
    });
  }
  if (part.fileContent) {
    result.fileContent = part.fileContent.map((entry) => {
      if (entry.content.length === 0) return entry;
      markOutputCut();
      return { ...entry, content: "" };
    });
  }
  if (part.input) {
    const compactedInput = compactToolInput(part.input, {
      omitKeys: FILE_EDIT_OMITTED_INPUT_KEYS,
      markCut: markInputCut,
    });
    if (compactedInput) result.input = compactedInput;
    else delete result.input;
  }
  if (failed) {
    compactFailedOutput(part, result, markOutputCut);
    return;
  }
  if (part.output !== undefined && part.output.length > 0) markOutputCut();
  delete result.output;
  if (part.error !== undefined && part.error.length > 0) {
    result.error = compactErrorText(part.error, markOutputCut);
  }
  applyDeferredResultFiles(part, result, markOutputCut);
};

const compactComputerUsePart = (
  part: AgentToolPart,
  result: AgentToolPart,
  markInputCut: () => void,
  markOutputCut: () => void,
): void => {
  if (part.computerUse) {
    const nextComputerUse: NonNullable<AgentToolPart["computerUse"]> = {
      action: part.computerUse.action,
    };
    if (part.computerUse.code !== undefined) {
      if (part.computerUse.code.length > COMPACT_COMPUTER_USE_CODE_PREVIEW) {
        markInputCut();
        const trimmed = part.computerUse.code
          .trimStart()
          .slice(0, COMPACT_COMPUTER_USE_CODE_PREVIEW)
          .trim();
        if (trimmed.length > 0) nextComputerUse.code = trimmed;
      } else {
        nextComputerUse.code = part.computerUse.code;
      }
    }
    if (part.computerUse.images && part.computerUse.images.length > 0) {
      markOutputCut();
      nextComputerUse.omittedImages = part.computerUse.images.map((image) => ({
        mimeType: image.mimeType,
      }));
    } else if (part.computerUse.omittedImages && part.computerUse.omittedImages.length > 0) {
      nextComputerUse.omittedImages = part.computerUse.omittedImages;
    }
    result.computerUse = nextComputerUse;
    if (part.input !== undefined) {
      delete result.input;
    }
  } else if (part.input) {
    const compactedInput = compactToolInput(part.input, { markCut: markInputCut });
    if (compactedInput) result.input = compactedInput;
    else delete result.input;
  }
  if (part.error !== undefined && part.error.length > 0) {
    result.error = compactErrorText(part.error, markOutputCut);
  }
  if (part.output !== undefined && part.output.length > COMPACT_COMPUTER_USE_OUTPUT_PREVIEW) {
    markOutputCut();
    result.output = part.output.trimStart().slice(0, COMPACT_COMPUTER_USE_OUTPUT_PREVIEW);
  }
  applyDeferredResultFiles(part, result, markOutputCut);
};

const compactGenericResultContent = (
  part: AgentToolPart,
  result: AgentToolPart,
  markOutputCut: () => void,
): void => {
  if (!part.resultContent || part.resultContent.length === 0) return;
  if (result.output !== undefined && result.output.length > 0) {
    applyDeferredResultFiles(part, result, markOutputCut);
    return;
  }
  const compactedContent: AgentToolResultContent[] = [];
  for (const item of part.resultContent) {
    if (item.kind === "text") {
      if (item.text.length > COMPACT_TOOL_STRING_LENGTH) {
        markOutputCut();
        compactedContent.push({
          kind: "text",
          text: item.text.slice(0, COMPACT_TOOL_STRING_LENGTH),
        });
      } else {
        compactedContent.push(item);
      }
    } else if (isRasterImageFile(item.file)) {
      compactedContent.push(compactResultFile(item, markOutputCut));
    } else {
      markOutputCut();
    }
  }
  if (compactedContent.length > 0) result.resultContent = compactedContent;
  else delete result.resultContent;
};

const compactToolPart = (part: AgentToolPart): AgentToolPart => {
  if (
    part.status === "pending" ||
    part.status === "running" ||
    COMPACT_WHOLE_TOOL_TYPES.has(part.toolType)
  ) {
    return part;
  }

  let inputCut = part.detailsOmitted?.input === true;
  let outputCut = part.detailsOmitted?.output === true;
  const markInputCut = (): void => {
    inputCut = true;
  };
  const markOutputCut = (): void => {
    outputCut = true;
  };

  const result: AgentToolPart = { ...part };
  const prunedMetadata = pruneToolMetadata(part.metadata);
  if (prunedMetadata !== undefined) result.metadata = prunedMetadata;
  else delete result.metadata;

  if (part.preview !== undefined && part.preview.length > COMPACT_TOOL_STRING_LENGTH) {
    result.preview = part.preview.slice(0, COMPACT_TOOL_STRING_LENGTH);
  }

  const failed = isFailedToolPart(part);
  if (part.toolType === "file_edit") {
    compactFileEditPart(part, result, failed, markInputCut, markOutputCut);
    return applyDetailsOmitted(result, inputCut, outputCut);
  }
  if (part.toolType === "computer_use") {
    compactComputerUsePart(part, result, markInputCut, markOutputCut);
    return applyDetailsOmitted(result, inputCut, outputCut);
  }

  const odtTool = readOdtToolName(part.tool);
  if (part.input) {
    const inlineCardKeys =
      odtTool === "odt_apply_workflow_event"
        ? new Set(["note"])
        : odtTool === ODT_SEND_SESSION_MESSAGE_TOOL_NAME
          ? new Set(["message"])
          : odtTool === "odt_create_task" || odtTool === "odt_update_task"
            ? new Set(["description"])
            : undefined;
    const omitKeys =
      odtTool === "odt_set_task_artifact" ? new Set(["content", "dataBase64"]) : undefined;
    const compactedInput = compactToolInput(part.input, {
      omitKeys,
      inlineCardKeys,
      markCut: markInputCut,
    });
    if (compactedInput) result.input = compactedInput;
    else delete result.input;
  }

  if (failed) {
    compactFailedOutput(part, result, markOutputCut);
    return applyDetailsOmitted(result, inputCut, outputCut);
  }

  if (part.error !== undefined && part.error.length > 0) {
    result.error = compactErrorText(part.error, markOutputCut);
  }

  const isWholeOutputOdt =
    (odtTool !== null && COMPACT_WHOLE_OUTPUT_ODT_TOOLS.has(odtTool)) ||
    isDesignerMutationTool(part.tool);
  if (isWholeOutputOdt) {
    if (part.output !== undefined && part.output.length > COMPACT_WHOLE_OUTPUT_MAX_LENGTH) {
      markOutputCut();
      delete result.output;
    }
    applyDeferredResultFiles(part, result, markOutputCut);
    return applyDetailsOmitted(result, inputCut, outputCut);
  }

  if (odtTool !== null && isOdtBrowserToolName(odtTool)) {
    if (part.output !== undefined) result.output = compactBrowserOutput(part.output, markOutputCut);
    applyDeferredResultFiles(part, result, markOutputCut);
    return applyDetailsOmitted(result, inputCut, outputCut);
  }

  const lowerTool = part.tool.trim().toLowerCase();
  const omitOutput =
    part.toolType === "read" ||
    part.toolType === "list" ||
    part.toolType === "search" ||
    OUTPUT_IGNORED_TOOL_NAMES.has(lowerTool) ||
    (part.toolType === "bash" && hasBashSummarySource(part));
  if (omitOutput) {
    if (part.output !== undefined && part.output.length > 0) markOutputCut();
    delete result.output;
    applyDeferredResultFiles(part, result, markOutputCut);
    return applyDetailsOmitted(result, inputCut, outputCut);
  }

  if (part.output !== undefined && part.output.length > COMPACT_TOOL_STRING_LENGTH) {
    markOutputCut();
    result.output = part.output.slice(0, COMPACT_TOOL_STRING_LENGTH);
  }
  compactGenericResultContent(part, result, markOutputCut);
  return applyDetailsOmitted(result, inputCut, outputCut);
};

const clipSubagentText = (value: string | undefined, maxLength: number): string | undefined =>
  value !== undefined && value.length > maxLength ? value.slice(0, maxLength) : value;

const compactSubagentPart = (
  part: Extract<AgentSessionHistoryMessage["parts"][number], { kind: "subagent" }>,
): Extract<AgentSessionHistoryMessage["parts"][number], { kind: "subagent" }> => {
  // Preserve full prompt because live-vs-history subagent correlation matches it exactly.
  const { metadata: _metadata, responsePreview, error, ...rest } = part;
  const compacted: Extract<AgentSessionHistoryMessage["parts"][number], { kind: "subagent" }> = {
    ...rest,
  };
  const nextPreview = clipSubagentText(responsePreview, COMPACT_SUBAGENT_TEXT_LENGTH);
  const nextError = clipSubagentText(error, COMPACT_SUBAGENT_TEXT_LENGTH);
  if (nextPreview !== undefined) compacted.responsePreview = nextPreview;
  if (nextError !== undefined) compacted.error = nextError;
  return compacted;
};

/** Compacts one history message in `compact` mode without losing transcript row fidelity. */
export const compactHistoryMessage = (
  message: AgentSessionHistoryMessage,
): AgentSessionHistoryMessage => {
  if (message.role === "system") return message;

  if (message.role === "user") {
    const parts = message.parts
      .filter((part) => part.kind !== "text" && part.kind !== "step")
      .map((part) => (part.kind === "tool" ? compactToolPart(part) : part));
    const currentDisplayParts = message.displayParts ?? [];
    const displayParts =
      currentDisplayParts.length === 1 &&
      currentDisplayParts[0]?.kind === "text" &&
      !currentDisplayParts[0].synthetic &&
      currentDisplayParts[0].text === message.text
        ? []
        : currentDisplayParts;
    return { ...message, displayParts, parts };
  }

  const parts: Extract<AgentSessionHistoryMessage, { role: "assistant" }>["parts"] = [];
  let hasNonSyntheticAssistantText = false;
  for (const part of message.parts) {
    if (part.kind === "step") {
      if (part.phase === "finish" && part.reason === "stop") {
        parts.push({
          kind: "step",
          messageId: part.messageId,
          partId: part.partId,
          phase: "finish",
          reason: "stop",
        });
      }
      continue;
    }
    if (part.kind === "text") {
      if (!part.synthetic && part.text.trim().length > 0) hasNonSyntheticAssistantText = true;
      parts.push(part);
      continue;
    }
    if (part.kind === "tool") {
      parts.push(compactToolPart(part));
      continue;
    }
    if (part.kind === "subagent") {
      parts.push(compactSubagentPart(part));
      continue;
    }
    parts.push(part);
  }
  return {
    ...message,
    text: hasNonSyntheticAssistantText ? "" : message.text,
    parts,
  };
};
