import {
  agentToolDataSchema,
  type AgentToolData,
  formatSessionId,
  isOdtSessionToolName,
  isOdtSubagentToolName,
  ODT_SUBAGENT_TOOL_RESPONSE_SCHEMAS,
  type OdtSubagentToolName,
  parseSessionLink,
} from "@openducktor/contracts";
import { z } from "zod";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import { extractAllFileEditData } from "./file-edit-tool";
import { extractPathFromInput, readInputString } from "./tool-input-utils";
import { getToolLifecyclePhase, hasNonEmptyText } from "./tool-lifecycle";
import { relativizeDisplayPath, relativizeSearchSummary } from "./tool-path-utils";
import { compactText, stripToolPrefix } from "./tool-text-utils";
import { readDesignerToolSummary } from "./designer-tool-call";
import { ODT_TOOL_CARDS, readOdtToolName, readOdtWorkflowsToolCallName } from "./odt-tool-call";
import { questionToolDetails } from "./question-tool-parser";
import { plural } from "../../lib/plural";
import { runStatus } from "../session-view/subagent-run-details";
import { parseToolOutput } from "./tool-output-utils";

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

const RETIRED_DOCUMENT_READERS = new Set([
  "read_task_documents",
  "odt_read_task_documents",
  "openducktor_odt_read_task_documents",
  "functions.openducktor_odt_read_task_documents",
  "mcp__openducktor__odt_read_task_documents",
]);

const SEARCH_PATH_DISPLAY_TOOL_NAMES = new Set([
  "glob",
  "grep",
  "find",
  "search",
  "ast_grep_search",
]);

const PATH_DISPLAY_TOOL_NAMES = new Set([
  "read",
  "cat",
  "view",
  "list",
  "ls",
  "edit",
  "multiedit",
  "write",
  "create",
  "file_write",
  "apply_patch",
  "str_replace",
  "str_replace_based_edit_tool",
  "patch",
  "insert",
  "replace",
  "lsp_diagnostic",
  "lsp_diagnostics",
  "lsp_find_references",
  "lsp_goto_definition",
  "lsp_prepare_rename",
  "lsp_symbols",
  "look_at",
]);

const summarizeSearchToolInput = (
  tool: string,
  input: AgentToolData | undefined,
): string | null => {
  if (!input) {
    return null;
  }
  const pattern = readInputString(input, [
    "pattern",
    "query",
    "regex",
    "glob",
    "expression",
    "name",
  ]);
  const path = readInputString(input, ["path", "cwd", "directory", "root", "basePath"]);
  const normalizedPath = path && path !== "." ? path : null;

  if (tool === "glob" && pattern && normalizedPath) {
    return `${pattern} in ${normalizedPath}`;
  }
  if ((tool === "glob" || tool === "grep" || tool === "find" || tool === "search") && pattern) {
    return normalizedPath ? `${pattern} in ${normalizedPath}` : pattern;
  }
  if (normalizedPath) {
    return normalizedPath;
  }
  if (path === ".") {
    return "workspace";
  }
  return null;
};

const parseStructuredOutputSummary = (output: string): string | null => {
  const trimmed = output.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return null;
  }

  try {
    const parsed = agentToolDataSchema.safeParse(JSON.parse(trimmed));
    if (!parsed.success) {
      return null;
    }
    const record = parsed.data;
    if (hasNonEmptyText(record.message)) {
      return compactText(record.message, 160);
    }

    if (hasNonEmptyText(record.result)) {
      return compactText(record.result, 160);
    }

    return null;
  } catch {
    return null;
  }
};

const countTodos = (value: AgentToolData[string]): number | null => {
  if (Array.isArray(value)) {
    return value.length;
  }
  const parsed = agentToolDataSchema.safeParse(value);
  if (!parsed.success) {
    return null;
  }
  const record = parsed.data;
  if (Array.isArray(record.todos)) {
    return record.todos.length;
  }
  if (Array.isArray(record.items)) {
    return record.items.length;
  }
  return null;
};

const countTodosFromInput = (input: AgentToolData | undefined): number | null => {
  if (!input) {
    return null;
  }
  return countTodos(input.todos ?? input.items ?? null);
};

const countTodosFromOutput = (output: string | undefined): number | null => {
  if (!output || output.trim().length === 0) {
    return null;
  }
  try {
    const parsed = z.json().parse(JSON.parse(output));
    return countTodos(parsed);
  } catch {
    return null;
  }
};

const normalizeDisplaySummary = (
  tool: string,
  summary: string,
  workingDirectory?: string | null,
): string => {
  if (SEARCH_PATH_DISPLAY_TOOL_NAMES.has(tool)) {
    return relativizeSearchSummary(summary, workingDirectory);
  }
  if (!PATH_DISPLAY_TOOL_NAMES.has(tool)) {
    return summary;
  }
  return relativizeDisplayPath(summary, workingDirectory);
};

/**
 * Each runtime gives its questions in its own shape, so the summary reads the parsed questions:
 * the prompt of one question, or the count of several questions. Each question shows its answer
 * under the line.
 */
const summarizeQuestions = (meta: ToolMeta): string => {
  const questions = questionToolDetails(meta);
  if (questions.length > 1) return plural(questions.length, "question");
  return questions[0] ? compactText(questions[0].prompt, 160) : "";
};

const extractTaskId = (input: AgentToolData | undefined): string | null => {
  const taskId = input?.taskId;
  return hasNonEmptyText(taskId) ? taskId.trim() : null;
};

function subagentToolSummary(tool: OdtSubagentToolName, meta: ToolMeta): string {
  const output = getToolLifecyclePhase(meta) === "completed" ? meta.output : undefined;
  switch (tool) {
    case "odt_list_subagent_models": {
      const page = parseToolOutput(ODT_SUBAGENT_TOOL_RESPONSE_SCHEMAS[tool], output);
      return [
        readInputString(meta.input, ["query"]),
        page && (page.models.length || !page.problem) ? plural(page.models.length, "model") : null,
        page?.remaining ? `${page.remaining} more` : null,
        page?.problem?.reason,
      ]
        .filter(Boolean)
        .join(" · ");
    }
    case "odt_get_subagent": {
      const run = parseToolOutput(ODT_SUBAGENT_TOOL_RESPONSE_SCHEMAS[tool], output);
      return run ? `${run.title} · ${runStatus(run)}` : "";
    }
    case "odt_start_subagent":
      return readInputString(meta.input, ["title"]) ?? "";
    case "odt_answer_subagent_question":
    case "odt_stop_subagent":
      return "";
  }
}

/**
 * The compact summary of a Tool Call. A cancelled call with error text shows that text. The output
 * and the message text of a failed call hold its error, so they never become its summary: a reader
 * shows the error on its own line.
 */
export const buildToolSummary = (
  meta: ToolMeta,
  content: string,
  workingDirectory?: string | null,
): string => {
  const lifecyclePhase = getToolLifecyclePhase(meta);
  if (lifecyclePhase === "cancelled" && hasNonEmptyText(meta.error)) {
    return compactText(meta.error, 220);
  }
  const lowerTool = meta.tool.toLowerCase();
  const toolType = meta.toolType;
  const isTodoTool = toolType === "todo";
  const odtTool = readOdtToolName(lowerTool);
  const isArtifactRead = odtTool === "odt_read_task_artifacts";
  const isDocumentRead = RETIRED_DOCUMENT_READERS.has(lowerTool);
  if (isArtifactRead || odtTool === "odt_delete_task_artifact" || isDocumentRead) {
    if (lifecyclePhase === "cancelled") {
      return hasNonEmptyText(meta.output) ? compactText(meta.output, 220) : "";
    }
    const taskId = extractTaskId(meta.input);
    if (!taskId) return "";
    if (isDocumentRead) {
      const documents = [];
      if (meta.input?.includeSpec === true) documents.push("Spec");
      if (meta.input?.includePlan === true) documents.push("Plan");
      if (meta.input?.includeQaReport === true) documents.push("QA report");
      return documents.length > 0 ? `${taskId} · ${documents.join(", ")}` : taskId;
    }
    const codes = Array.isArray(meta.input?.codes) ? meta.input.codes.filter(hasNonEmptyText) : [];
    const requestedCodes = isArtifactRead
      ? codes.join(", ")
      : readInputString(meta.input, ["code"]);
    return requestedCodes ? `${taskId} · ${requestedCodes}` : taskId;
  }
  if (odtTool !== null && ODT_TOOL_CARDS.has(odtTool)) return "";
  if (lifecyclePhase === "preparing") return "";
  if (odtTool !== null && isOdtSubagentToolName(odtTool)) {
    return compactText(subagentToolSummary(odtTool, meta), 160);
  }
  // A Workflow designer call names the workflow or role that it acts on, and what it changed.
  const designerTool = readOdtWorkflowsToolCallName(lowerTool);
  if (designerTool !== null) return readDesignerToolSummary(designerTool, meta);
  if (toolType === "question") return summarizeQuestions(meta);
  const fileEditData =
    toolType === "file_edit" ? extractAllFileEditData(meta, workingDirectory) : [];

  if (odtTool !== null && isOdtSessionToolName(odtTool)) {
    return compactText(sessionToolSummary(meta.input), 160);
  }

  if (lowerTool === "read_task" || odtTool === "odt_read_task") {
    const taskId = extractTaskId(meta.input);
    if (taskId) {
      return taskId;
    }
  }

  if (isTodoTool) {
    const todoCount = countTodosFromOutput(meta.output) ?? countTodosFromInput(meta.input);
    if (todoCount !== null) {
      return `${todoCount} todo${todoCount === 1 ? "" : "s"}`;
    }
    if (lifecyclePhase === "queued" || lifecyclePhase === "executing") {
      return "updating todos";
    }
    if (lifecyclePhase === "completed") {
      return "todos updated";
    }
    if (lifecyclePhase === "cancelled") {
      return "todos update cancelled";
    }
  }

  if (lowerTool === "execute") {
    return compactText(readInputString(meta.input, ["code"]) ?? "", 160);
  }

  const command = meta.input?.command;
  if (toolType === "bash" && hasNonEmptyText(command)) {
    return compactText(command, 120);
  }

  if (lifecyclePhase === "completed" && fileEditData.length > 0) {
    return "";
  }

  if (meta.preview !== undefined && meta.preview.trim().length > 0) {
    return compactText(normalizeDisplaySummary(lowerTool, meta.preview, workingDirectory), 160);
  }

  if (meta.title && meta.title.trim().length > 0) {
    return compactText(normalizeDisplaySummary(lowerTool, meta.title, workingDirectory), 160);
  }

  const path = extractPathFromInput(meta.input);
  const searchSummary = summarizeSearchToolInput(lowerTool, meta.input);
  if (searchSummary) {
    return compactText(relativizeSearchSummary(searchSummary, workingDirectory), 160);
  }

  if (fileEditData.length > 1) {
    return lifecyclePhase === "completed"
      ? `${fileEditData.length} files modified`
      : `${fileEditData.length} files`;
  }

  const singleFileEditData = fileEditData[0];
  if (singleFileEditData) {
    return compactText(singleFileEditData.filePath, 160);
  }

  if (path && lowerTool !== "glob" && lowerTool !== "grep") {
    return compactText(relativizeDisplayPath(path, workingDirectory), 160);
  }

  if (lifecyclePhase === "failed") {
    return "";
  }

  if (!OUTPUT_IGNORED_TOOL_NAMES.has(lowerTool) && hasNonEmptyText(meta.output)) {
    const structured = parseStructuredOutputSummary(meta.output);
    if (structured) {
      return structured;
    }
    return compactText(meta.output, 160);
  }

  const fromContent = stripToolPrefix(meta.tool, content);
  if (fromContent.length > 0) {
    return compactText(fromContent, 160);
  }

  return "";
};

/** The session or the filter of a session tool call, as an OpenDucktor session ID or text. */
const sessionToolSummary = (input: ToolMeta["input"]): string => {
  const session = readInputString(input, ["session"]);
  if (session) {
    const link = parseSessionLink(session);
    return link ? formatSessionId(link) : session;
  }
  return readInputString(input, ["query", "taskId"]) ?? "";
};
