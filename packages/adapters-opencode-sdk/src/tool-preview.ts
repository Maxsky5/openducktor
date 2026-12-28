import { type OpenCodeProtocolObject, opencodeProtocolObjectSchema } from "./guards";
import { basenameForPath } from "@openducktor/path-support";
import { z } from "zod";
import { resolveOpencodeToolStrategy } from "./tool-strategy-catalog";

const stringSchema = z.string();
const finiteNumberSchema = z.number().finite();
const PREVIEW_MAX_LENGTH = 160;

const compactText = (value: string): string => {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= PREVIEW_MAX_LENGTH) {
    return normalized;
  }
  return `${normalized.slice(0, PREVIEW_MAX_LENGTH)}...`;
};

const readTrimmedString = (
  source: OpenCodeProtocolObject | undefined,
  keys: string[],
): string | null => {
  if (!source) {
    return null;
  }
  for (const key of keys) {
    const parsed = stringSchema.safeParse(source[key]);
    if (parsed.success && parsed.data.trim().length > 0) {
      return parsed.data.trim();
    }
  }
  return null;
};

const extractPathFromInput = (input: OpenCodeProtocolObject | undefined): string | null => {
  return readTrimmedString(input, ["filePath", "file_path", "path", "file", "filename"]);
};

const extractBaseName = (value: string): string => {
  const lastSegment = basenameForPath(value) || value;
  return lastSegment.replace(/\.[^.]+$/, "");
};

const summarizeSearchInput = (tool: string, input: OpenCodeProtocolObject): string | null => {
  const pattern = readTrimmedString(input, [
    "pattern",
    "query",
    "regex",
    "glob",
    "expression",
    "name",
    "rule",
  ]);
  const path = readTrimmedString(input, ["path", "cwd", "directory", "root", "basePath"]);
  const normalizedPath = path && path !== "." ? path : null;

  if (pattern && normalizedPath) {
    return `${pattern} in ${normalizedPath}`;
  }
  if (pattern) {
    return pattern;
  }
  if (normalizedPath) {
    return normalizedPath;
  }
  if (tool === "find" && path === ".") {
    return "workspace";
  }
  return null;
};

const summarizeTodoTool = (input: OpenCodeProtocolObject | undefined): string | null => {
  const todos = input?.todos ?? input?.items;
  return Array.isArray(todos) ? `${todos.length} todo${todos.length === 1 ? "" : "s"}` : null;
};

const summarizeQuestionTool = (
  input: OpenCodeProtocolObject | undefined,
  metadata: OpenCodeProtocolObject | undefined,
): string | null => {
  const sources = [input, metadata];
  for (const source of sources) {
    const questions = source?.questions;
    if (!Array.isArray(questions) || questions.length === 0) {
      continue;
    }
    const firstQuestion = opencodeProtocolObjectSchema.safeParse(questions[0]);
    const prompt = readTrimmedString(firstQuestion.success ? firstQuestion.data : undefined, [
      "question",
      "prompt",
      "label",
    ]);
    if (prompt) {
      return prompt;
    }
    return `${questions.length} question${questions.length === 1 ? "" : "s"}`;
  }
  return null;
};

const summarizeTaskTool = (
  input: OpenCodeProtocolObject | undefined,
  metadata: OpenCodeProtocolObject | undefined,
): string | null => {
  const results = metadata?.summary;
  if (Array.isArray(results)) {
    return `${results.length} subagent result${results.length === 1 ? "" : "s"}`;
  }

  const sessionId = readTrimmedString(metadata, ["sessionId"]);
  if (sessionId) {
    return `Subagent session ${sessionId.slice(0, 8)}`;
  }

  return readTrimmedString(input, ["agent", "description", "prompt"]);
};

const summarizeOdtTool = (
  tool: string,
  input: OpenCodeProtocolObject | undefined,
): string | null => {
  if (tool === "odt_apply_workflow_event") {
    const eventId = readTrimmedString(input, ["eventId"]);
    const note = readTrimmedString(input, ["note"]);
    return [eventId, note].filter((value) => value && value.length > 0).join(" · ") || null;
  }
  if (tool === "odt_set_pull_request") {
    const providerId = readTrimmedString(input, ["providerId"]);
    const parsedNumber = finiteNumberSchema.safeParse(input?.number);
    const number = parsedNumber.success ? `#${parsedNumber.data}` : null;
    const taskId = readTrimmedString(input, ["taskId"]);
    return [taskId, providerId, number].filter((value) => value && value.length > 0).join(" · ");
  }
  return readTrimmedString(input, ["taskId"]);
};

const summarizeSkillTool = (input: OpenCodeProtocolObject | undefined): string | null => {
  const direct =
    readTrimmedString(input, ["name", "skillName", "skill", "id"]) ??
    readTrimmedString(opencodeProtocolObjectSchema.safeParse(input?.skill).data, ["name", "id"]);
  if (direct) {
    return direct;
  }

  const path = readTrimmedString(input, ["path", "filePath"]);
  return path ? extractBaseName(path) : null;
};

const summarizeWebTool = (
  tool: string,
  input: OpenCodeProtocolObject | undefined,
): string | null => {
  if (tool === "webfetch") {
    return readTrimmedString(input, ["url", "href"]);
  }
  return readTrimmedString(input, ["query", "q", "url"]);
};

const summarizeContextTool = (
  tool: string,
  input: OpenCodeProtocolObject | undefined,
): string | null => {
  if (tool === "context7_resolve-library-id") {
    return readTrimmedString(input, ["libraryName", "query"]);
  }
  if (tool === "context7_query-docs") {
    return readTrimmedString(input, ["query", "libraryId"]);
  }
  return null;
};

const summarizeGithubSearchTool = (input: OpenCodeProtocolObject | undefined): string | null => {
  const query = readTrimmedString(input, ["query"]);
  const repo = readTrimmedString(input, ["repo"]);
  if (query && repo) {
    return `${query} in ${repo}`;
  }
  return query ?? repo;
};

const summarizeLspTool = (input: OpenCodeProtocolObject | undefined): string | null => {
  return (
    readTrimmedString(input, ["symbol", "name", "query"]) ??
    extractPathFromInput(input) ??
    readTrimmedString(input, ["word"])
  );
};

const summarizeGenericInput = (input: OpenCodeProtocolObject | undefined): string | null => {
  return (
    readTrimmedString(input, ["url", "query", "pattern", "symbol", "libraryId", "libraryName"]) ??
    extractPathFromInput(input) ??
    readTrimmedString(input, ["name", "id", "prompt", "description"])
  );
};

export const deriveToolPreview = (input: {
  tool: string;
  rawInput: OpenCodeProtocolObject;
  metadata?: OpenCodeProtocolObject | undefined;
}): string | undefined => {
  const strategy = resolveOpencodeToolStrategy(input.tool);
  const tool = strategy.canonicalName;
  const rawInput = input.rawInput;

  let preview: string | null;
  switch (strategy.previewStrategy) {
    case "shell":
      preview = readTrimmedString(rawInput, ["command"]);
      break;
    case "read":
      preview = extractPathFromInput(rawInput);
      break;
    case "list":
      preview = readTrimmedString(rawInput, ["path", "cwd", "directory"]);
      break;
    case "search":
      preview = summarizeSearchInput(tool, rawInput);
      break;
    case "skill":
      preview = summarizeSkillTool(rawInput);
      break;
    case "todo":
      preview = summarizeTodoTool(rawInput);
      break;
    case "question":
      preview = summarizeQuestionTool(rawInput, input.metadata);
      break;
    case "task":
      preview = summarizeTaskTool(rawInput, input.metadata);
      break;
    case "workflow":
      preview = summarizeOdtTool(tool, rawInput);
      break;
    case "web":
      preview = summarizeWebTool(tool, rawInput);
      break;
    case "context":
      preview = summarizeContextTool(tool, rawInput);
      break;
    case "github_search":
      preview = summarizeGithubSearchTool(rawInput);
      break;
    case "lsp":
      preview = summarizeLspTool(rawInput);
      break;
    case "session":
      preview = readTrimmedString(rawInput, ["sessionId", "query", "id", "name"]);
      break;
    case "generic":
      preview = null;
      break;
  }

  const resolvedPreview = preview ?? summarizeGenericInput(rawInput);
  if (!resolvedPreview) {
    return undefined;
  }
  return compactText(resolvedPreview);
};
