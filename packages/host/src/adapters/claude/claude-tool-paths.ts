import { relative } from "node:path";
import { isContainedPath } from "../../application/filesystem/workspace-files-paths";
import type { ClaudeProtocolObject } from "./claude-agent-sdk-ingress-schemas";
import type { ClaudeSessionContext } from "./claude-agent-sdk-types";
import {
  normalizePathForComparison,
  pathStartsWith,
  resolveAgainstWorkingDirectory,
  toProjectRelativePath,
} from "@openducktor/path-support";
import { z } from "zod";
const SESSION_PATH_INPUT_KEYS = [
  "file_path",
  "path",
  "repo",
  "notebook_path",
  "target_file",
] as const;
const claudePathInputSchema = z.string().refine((value) => value.trim().length > 0);

export const rewriteSessionPath = (session: ClaudeSessionContext, value: string): string => {
  const repoPath = session.checkoutPath;
  const { workingDirectory } = session.input;
  if (repoPath === null) return value;
  if (normalizePathForComparison(repoPath) === normalizePathForComparison(workingDirectory)) {
    return value;
  }
  if (pathStartsWith(value, workingDirectory)) {
    return value;
  }
  if (normalizePathForComparison(value) === normalizePathForComparison(repoPath)) {
    return workingDirectory;
  }
  if (pathStartsWith(value, repoPath)) {
    return resolveAgainstWorkingDirectory(workingDirectory, toProjectRelativePath(value, repoPath));
  }
  return value;
};

export const normalizeToolInputForSession = (
  session: ClaudeSessionContext,
  toolInput: ClaudeProtocolObject,
): ClaudeProtocolObject => {
  const nextInput = { ...toolInput };
  let changed = false;

  for (const key of SESSION_PATH_INPUT_KEYS) {
    const value = nextInput[key];
    const parsed = claudePathInputSchema.safeParse(value);
    if (!parsed.success) {
      continue;
    }
    const rewritten = rewriteSessionPath(session, parsed.data);
    if (rewritten !== parsed.data) {
      nextInput[key] = rewritten;
      changed = true;
    }
  }

  return changed ? nextInput : toolInput;
};

const readOnlyToolPathValues = (
  session: ClaudeSessionContext,
  toolInput: ClaudeProtocolObject,
  blockedPath: string | undefined,
): string[] => {
  const paths: string[] = [];
  if (blockedPath) {
    paths.push(rewriteSessionPath(session, blockedPath));
  }

  for (const key of SESSION_PATH_INPUT_KEYS) {
    const value = toolInput[key];
    const parsed = claudePathInputSchema.safeParse(value);
    if (parsed.success) {
      paths.push(parsed.data);
    }
  }

  return paths;
};

const canonicalReadPathViolation = async (
  session: ClaudeSessionContext,
  rawPath: string,
  canonicalizePath: (path: string) => Promise<string>,
): Promise<string | null> => {
  const candidate = rawPath.trim();
  if (!candidate || candidate.startsWith("~")) {
    return rawPath;
  }
  const resolvedPath = resolveAgainstWorkingDirectory(session.input.workingDirectory, candidate);
  try {
    const [canonicalWorkingDirectory, canonicalCandidate] = await Promise.all([
      canonicalizePath(session.input.workingDirectory),
      canonicalizePath(resolvedPath),
    ]);
    return isContainedPath({ relative }, canonicalWorkingDirectory, canonicalCandidate)
      ? null
      : rawPath;
  } catch {
    return `${rawPath} (path could not be resolved canonically)`;
  }
};

export const findReadOnlyPathPolicyViolation = async (
  session: ClaudeSessionContext,
  toolInput: ClaudeProtocolObject,
  blockedPath: string | undefined,
  canonicalizePath: (path: string) => Promise<string>,
): Promise<string | null> => {
  const paths = readOnlyToolPathValues(session, toolInput, blockedPath);
  for (const path of paths) {
    const violation = await canonicalReadPathViolation(session, path, canonicalizePath);
    if (violation) {
      return violation;
    }
  }
  return null;
};
