import type { FileDiff } from "@openducktor/contracts";
import { countRenderableFileDiffLines, selectRenderableFileDiff } from "@openducktor/core";
import { createTwoFilesPatch } from "diff";
import { z } from "zod";
import type { ClaudeDecodedToolResult, ClaudeDecodedToolUse } from "./claude-agent-sdk-tool-shapes";
import {
  claudeProtocolObjectSchema,
  type ClaudeProtocolObject,
} from "./claude-agent-sdk-ingress-schemas";
import { readStringProp } from "./claude-agent-sdk-utils";

const stringSchema = z.string();

type ClaudeFileEditPayload = {
  fileDiffs?: FileDiff[];
};

const structuredPatchHunkSchema = z.looseObject({
  lines: z.array(z.unknown()),
  newLines: z.number().finite(),
  newStart: z.number().finite(),
  oldLines: z.number().finite(),
  oldStart: z.number().finite(),
});

const normalizeToolName = (tool: string): string => tool.trim().toLowerCase();

export const isClaudeFileEditTool = (tool: string): boolean =>
  new Set(["edit", "multiedit", "notebookedit", "write"]).has(normalizeToolName(tool));

const readRecordProp = (record: ClaudeProtocolObject, key: string): ClaudeProtocolObject | null => {
  const parsed = claudeProtocolObjectSchema.safeParse(record[key]);
  return parsed.success ? parsed.data : null;
};

const readStringValue = (record: ClaudeProtocolObject, key: string): string | undefined => {
  const parsed = stringSchema.safeParse(record[key]);
  return parsed.success ? parsed.data : undefined;
};

const diffHeaderPath = (file: string): string =>
  file.replaceAll("\\", "/").replace(/^\/+/, "").replace(/^\.\//, "");

const readStructuredPatchHunk = (value: ClaudeProtocolObject[string]): string | null => {
  const parsed = structuredPatchHunkSchema.safeParse(value);
  if (!parsed.success) {
    return null;
  }
  const { oldStart, oldLines, newStart, newLines, lines } = parsed.data;
  const hunkLines = lines.flatMap((line) => {
    const text = stringSchema.safeParse(line);
    return text.success && text.data.length > 0 ? [text.data] : [];
  });
  return [`@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`, ...hunkLines].join("\n");
};

const readStructuredPatch = (
  value: ClaudeProtocolObject[string] | undefined,
  file: string | undefined,
): string | null => {
  if (!Array.isArray(value)) {
    return null;
  }
  const hunks = value.map(readStructuredPatchHunk).filter((hunk): hunk is string => hunk !== null);
  if (hunks.length === 0 || !file?.trim()) {
    return null;
  }
  const fileHeaderPath = diffHeaderPath(file);
  return [
    `diff --git a/${fileHeaderPath} b/${fileHeaderPath}`,
    `--- a/${fileHeaderPath}`,
    `+++ b/${fileHeaderPath}`,
    ...hunks,
  ].join("\n");
};

const readInputFilePath = (input: ClaudeDecodedToolUse["input"]): string | undefined => {
  if (!input) {
    return undefined;
  }
  return readStringProp(input, "file_path") ?? readStringProp(input, "notebook_path");
};

const readFilePath = (
  record: ClaudeProtocolObject,
  input: ClaudeDecodedToolUse["input"],
): string | undefined => readStringProp(record, "filePath") ?? readInputFilePath(input);

const readPatchFromRecord = (
  record: ClaudeProtocolObject,
  file: string | undefined,
  tool: string,
): string | null => {
  const originalFile = readStringProp(record, "original_file");
  const updatedFile = readStringProp(record, "updated_file");
  if (file && originalFile !== undefined && updatedFile !== undefined) {
    return createTwoFilesPatch(file, file, originalFile, updatedFile, "", "", { context: 3 });
  }

  const gitDiff = readRecordProp(record, "gitDiff");
  const patch =
    (gitDiff && readStringProp(gitDiff, "patch")) ??
    readStructuredPatch(record.structuredPatch, file);
  if (patch) {
    return patch;
  }

  if (normalizeToolName(tool) === "write" && file) {
    const resultType = readStringProp(record, "type")?.toLowerCase();
    const content = readStringValue(record, "content");
    if (resultType === "create" && content !== undefined) {
      return createTwoFilesPatch(file, file, "", content, "", "", { context: 3 });
    }
    const originalFile = readStringValue(record, "originalFile");
    if (resultType === "update" && originalFile !== undefined && content !== undefined) {
      return createTwoFilesPatch(file, file, originalFile, content, "", "", { context: 3 });
    }
  }

  return null;
};

const changeTypeFromToolInput = (
  tool: string,
  input: ClaudeDecodedToolUse["input"],
  record: ClaudeProtocolObject,
): FileDiff["type"] => {
  if (normalizeToolName(tool) === "write") {
    return readStringProp(record, "type")?.toLowerCase() === "create" ? "added" : "modified";
  }
  const oldString = input?.old_string ?? input?.oldString;
  const parsedOldString = stringSchema.safeParse(oldString);
  return parsedOldString.success && parsedOldString.data.length === 0 ? "added" : "modified";
};

const normalizeClaudeFileDiff = ({
  file,
  patch,
  type,
}: {
  file: string | undefined;
  patch: string | null;
  type: FileDiff["type"];
}): FileDiff | null => {
  if (!file?.trim() || !patch) {
    return null;
  }
  const diff = selectRenderableFileDiff(patch, file, {
    changeType: type,
    windowsPaths: process.platform === "win32",
  });
  if (!diff) {
    return null;
  }
  const { additions, deletions } = countRenderableFileDiffLines(diff);
  return { file, type, additions, deletions, diff };
};

const readClaudeFileDiffs = ({
  input,
  raw,
  tool,
}: {
  input: ClaudeDecodedToolUse["input"];
  raw: ClaudeDecodedToolResult["raw"];
  tool: string;
}): FileDiff[] => {
  const diffs: FileDiff[] = [];
  const seen = new Set<string>();
  const toolUseResult = readRecordProp(raw, "toolUseResult");
  for (const record of toolUseResult ? [raw, toolUseResult] : [raw]) {
    const type = changeTypeFromToolInput(tool, input, record);
    const file = readFilePath(record, input);
    const patch = readPatchFromRecord(record, file, tool);
    const diff = normalizeClaudeFileDiff({ file, patch, type });
    if (!diff) {
      continue;
    }
    const key = `${diff.file}\n${diff.diff}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    diffs.push(diff);
  }
  return diffs;
};

export const readClaudeFileEditPayload = ({
  input,
  raw,
  tool,
}: {
  input: ClaudeDecodedToolUse["input"];
  raw: ClaudeDecodedToolResult["raw"];
  tool: string;
}): ClaudeFileEditPayload => {
  if (!isClaudeFileEditTool(tool)) {
    return {};
  }

  const fileDiffs = readClaudeFileDiffs({ input, raw, tool });
  if (fileDiffs.length > 0) {
    return { fileDiffs };
  }

  return {};
};
