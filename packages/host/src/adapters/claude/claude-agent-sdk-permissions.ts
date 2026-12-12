import { realpath } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";
import type { CanUseTool, PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import {
  type AgentToolDenial,
  CLAUDE_RUNTIME_DESCRIPTOR,
  claudeToolName,
  isOdtWorkflowDesignerApprovalToolName,
  isOdtWorkflowDesignerToolName,
  ODT_WORKFLOWS_MCP_SERVER_NAME,
  parseOdtRuntimeToolId,
} from "@openducktor/contracts";
import type { AgentEvent, WorkflowRolePolicy } from "@openducktor/core";
import {
  normalizePathForComparison,
  pathStartsWith,
  resolveAgainstWorkingDirectory,
  toProjectRelativePath,
} from "@openducktor/path-support";
import { z } from "zod";
import { disabledToolReason } from "./claude-tool-availability";
import { claudeReadOnlyRoleDenial, recordClaudeToolDenial } from "./claude-agent-sdk-tool-denials";
import {
  claudePendingInputResolutionRoute,
  claudeSubagentPendingInputRoute,
  emitClaudePendingInputEvent,
} from "./claude-agent-sdk-pending-input-routing";
import {
  isClaudeAskUserQuestionTool,
  requestClaudeAskUserQuestion,
} from "./claude-agent-sdk-questions";
import {
  type ClaudeProtocolObject,
  parseClaudeCanonicalJsonObject,
} from "./claude-agent-sdk-ingress-schemas";
import type { ClaudeSessionContext } from "./claude-agent-sdk-types";
import {
  canonicalOdtToolName,
  claudeWorkflowRole,
  mutationForTool,
  permissionRequestTypeForTool,
  readStringProp,
} from "./claude-agent-sdk-utils";

type CreateClaudeCanUseToolInput = {
  session: ClaudeSessionContext;
  /** The policy of the workflow role, or null for a repository session. */
  rolePolicy: WorkflowRolePolicy | null;
  now: () => string;
  randomId: () => string;
  emit: (session: ClaudeSessionContext, event: AgentEvent) => void;
  canonicalizePath?: (path: string) => Promise<string>;
};

export type ClaudeToolUseAuthorization =
  | {
      behavior: "allow";
      approval: "automatic" | "interactive" | "workflow_role" | "trusted_odt";
      toolInput: ClaudeProtocolObject;
    }
  | {
      behavior: "deny";
      message: string;
      /** The tool denial to show, when the read-only workflow role denies the call. */
      denial?: AgentToolDenial;
    };

type AuthorizeClaudeToolUseInput = {
  session: ClaudeSessionContext;
  rolePolicy: WorkflowRolePolicy | null;
  toolInput: ClaudeProtocolObject;
  toolName: string;
  blockedPath?: string;
  canonicalizePath?: (path: string) => Promise<string>;
};

const withAllowedToolInput = (
  result: PermissionResult,
  toolInput: ClaudeProtocolObject,
): PermissionResult =>
  result.behavior === "allow"
    ? {
        ...result,
        updatedInput: result.updatedInput ?? toolInput,
      }
    : result;

const denyReadOnlyPolicy = (message: string): PermissionResult => ({
  behavior: "deny",
  decisionClassification: "user_reject",
  message,
});

const SESSION_PATH_INPUT_KEYS = [
  "file_path",
  "path",
  "repo",
  "notebook_path",
  "target_file",
] as const;
const claudePathInputSchema = z.string().refine((value) => value.trim().length > 0);

const rewriteSessionPath = (session: ClaudeSessionContext, value: string): string => {
  const repoPath = session.checkoutPath;
  const { workingDirectory } = session.input;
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

const normalizeToolInputForSession = (
  session: ClaudeSessionContext,
  _toolName: string,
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

const isInsideCanonicalWorkingDirectory = (
  canonicalWorkingDirectory: string,
  canonicalCandidate: string,
): boolean => {
  const relativePath = relative(canonicalWorkingDirectory, canonicalCandidate);
  return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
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
    return isInsideCanonicalWorkingDirectory(canonicalWorkingDirectory, canonicalCandidate)
      ? null
      : rawPath;
  } catch {
    return `${rawPath} (path could not be resolved canonically)`;
  }
};

const findReadOnlyPathPolicyViolation = async (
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

export const authorizeClaudeToolUse = ({
  blockedPath,
  canonicalizePath = realpath,
  rolePolicy,
  session,
  toolInput,
  toolName,
}: AuthorizeClaudeToolUseInput):
  | ClaudeToolUseAuthorization
  | Promise<ClaudeToolUseAuthorization> => {
  if (session.disabledTools?.has(claudeToolName(toolName))) {
    return { behavior: "deny", message: disabledToolReason(toolName) };
  }
  const workflowsTool = parseOdtRuntimeToolId(ODT_WORKFLOWS_MCP_SERVER_NAME, toolName);
  if (workflowsTool !== null) {
    // The approval tools stay interactive, so the `permissions.ask` rules of the session make
    // Claude ask the user.
    const trusted =
      isOdtWorkflowDesignerToolName(workflowsTool) &&
      !isOdtWorkflowDesignerApprovalToolName(workflowsTool);
    return { behavior: "allow", approval: trusted ? "trusted_odt" : "interactive", toolInput };
  }
  const effectiveToolInput = normalizeToolInputForSession(session, toolName, toolInput);
  if (isClaudeAskUserQuestionTool(toolName)) {
    return { behavior: "allow", approval: "interactive", toolInput: effectiveToolInput };
  }

  const role = claudeWorkflowRole(session.input);
  const odtToolName = canonicalOdtToolName(toolName);
  if (odtToolName && session.input.sessionScope.kind === "repository") {
    return { behavior: "allow", approval: "trusted_odt", toolInput: effectiveToolInput };
  }
  if (odtToolName && rolePolicy) {
    if (!rolePolicy.tools.some((allowedToolName) => allowedToolName === odtToolName)) {
      return {
        behavior: "deny",
        message: `Tool ${odtToolName} is not allowed for ${role} sessions.`,
      };
    }
    return { behavior: "allow", approval: "workflow_role", toolInput: effectiveToolInput };
  }

  const mutation = mutationForTool(toolName, effectiveToolInput);
  if (rolePolicy?.readOnly) {
    const readOnlyDeny = (message: string): ClaudeToolUseAuthorization => ({
      behavior: "deny",
      message,
      denial: claudeReadOnlyRoleDenial(message),
    });
    if (
      CLAUDE_RUNTIME_DESCRIPTOR.readOnlyRoleBlockedTools.some(
        (blockedTool) => blockedTool.toLowerCase() === toolName.toLowerCase(),
      )
    ) {
      return readOnlyDeny(`Tool ${toolName} is disabled for read-only OpenDucktor workflow roles.`);
    }
    if (mutation === "mutating") {
      return readOnlyDeny(`Tool ${toolName} is disabled for read-only OpenDucktor workflow roles.`);
    }
    if (mutation === "unknown") {
      return { behavior: "allow", approval: "interactive", toolInput: effectiveToolInput };
    }
    return findReadOnlyPathPolicyViolation(
      session,
      effectiveToolInput,
      blockedPath,
      canonicalizePath,
    ).then((pathViolation): ClaudeToolUseAuthorization => {
      if (pathViolation) {
        return readOnlyDeny(
          `Tool ${toolName} attempted to read outside the session working directory: ${pathViolation}`,
        );
      }
      return { behavior: "allow", approval: "automatic", toolInput: effectiveToolInput };
    });
  }

  if (mutation === "read_only") {
    return findReadOnlyPathPolicyViolation(
      session,
      effectiveToolInput,
      blockedPath,
      canonicalizePath,
    ).then((pathViolation): ClaudeToolUseAuthorization => ({
      behavior: "allow",
      approval: pathViolation ? "interactive" : "automatic",
      toolInput: effectiveToolInput,
    }));
  }

  return { behavior: "allow", approval: "interactive", toolInput: effectiveToolInput };
};

export const createClaudeCanUseTool = (input: CreateClaudeCanUseToolInput): CanUseTool => {
  const { canonicalizePath = realpath, emit, now, randomId, rolePolicy, session } = input;
  return async (toolName, toolInput, options) => {
    const handleAuthorization = (
      authorization: ClaudeToolUseAuthorization,
    ): PermissionResult | Promise<PermissionResult> => {
      if (authorization.behavior === "deny") {
        if (authorization.denial) {
          recordClaudeToolDenial(session, options.toolUseID, { denial: authorization.denial });
        }
        return denyReadOnlyPolicy(authorization.message);
      }
      const effectiveToolInput = authorization.toolInput;
      if (isClaudeAskUserQuestionTool(toolName)) {
        if (options.signal.aborted) {
          return {
            behavior: "deny",
            message: "Claude question request was aborted.",
            interrupt: true,
          };
        }
        return requestClaudeAskUserQuestion({
          emit,
          now,
          randomId,
          session,
          signal: options.signal,
          toolInput: effectiveToolInput,
          toolUseID: options.toolUseID,
          agentID: options.agentID,
        }).then((result): PermissionResult => {
          if (!result) {
            return {
              behavior: "deny",
              message: "Claude question request was aborted.",
              interrupt: true,
            };
          }
          return withAllowedToolInput(
            {
              behavior: "allow",
              updatedInput: {
                ...effectiveToolInput,
                answers: result.answers,
              },
            },
            effectiveToolInput,
          );
        });
      }

      const mutation = mutationForTool(toolName, effectiveToolInput);

      if (options.signal.aborted) {
        return {
          behavior: "deny",
          message: "Claude permission request was aborted.",
          interrupt: true,
        };
      }

      const requestId = randomId();
      const command = readStringProp(effectiveToolInput, "command");
      const canonicalToolInput = parseClaudeCanonicalJsonObject(
        effectiveToolInput,
        "claudePermissionToolInput",
      );
      const blockedPath = options.blockedPath
        ? rewriteSessionPath(session, options.blockedPath)
        : undefined;
      const tool: Extract<AgentEvent, { type: "approval_required" }>["tool"] = {
        name: toolName,
        input: canonicalToolInput,
      };
      if (options.displayName) {
        tool.title = options.displayName;
      }
      const metadata: Extract<AgentEvent, { type: "approval_required" }>["metadata"] = {
        runtime: "claude",
      };
      if (options.agentID) {
        metadata.agentId = options.agentID;
      }
      const event: Extract<AgentEvent, { type: "approval_required" }> = {
        type: "approval_required",
        externalSessionId: session.externalSessionId,
        timestamp: now(),
        requestId,
        requestType: permissionRequestTypeForTool(toolName),
        title: options.title ?? options.displayName ?? `Approve ${toolName}`,
        tool,
        mutation,
        supportedReplyOutcomes: ["approve_once", "reject"],
        metadata,
        ...claudeSubagentPendingInputRoute(session, options.agentID),
      };
      if (options.description) {
        event.summary = options.description;
      }
      if (options.decisionReason) {
        event.details = options.decisionReason;
      }
      if (blockedPath) {
        event.affectedPaths = [blockedPath];
      }
      if (command) {
        event.command = {
          command,
          workingDirectory: session.input.workingDirectory,
        };
      }
      return new Promise<PermissionResult>((resolveResult, rejectResult) => {
        let requestPublished = false;
        const onAbort = () => {
          if (!session.pendingApprovals.delete(requestId)) {
            return;
          }
          if (requestPublished) {
            try {
              emitClaudePendingInputEvent({
                emit,
                session,
                event: {
                  type: "approval_resolved",
                  externalSessionId: session.externalSessionId,
                  timestamp: now(),
                  requestId,
                  ...claudePendingInputResolutionRoute(event),
                },
              });
            } catch (error) {
              rejectResult(error);
              return;
            }
          }
          resolveResult({
            behavior: "deny",
            message: "Claude permission request was aborted.",
            interrupt: true,
          });
        };
        options.signal.addEventListener("abort", onAbort, { once: true });
        session.pendingApprovals.set(requestId, {
          event,
          toolUseId: options.toolUseID,
          resolve: (result) => {
            options.signal.removeEventListener("abort", onAbort);
            resolveResult(withAllowedToolInput(result, effectiveToolInput));
          },
        });
        if (options.signal.aborted) {
          onAbort();
          return;
        }
        try {
          emitClaudePendingInputEvent({ emit, event, session });
          requestPublished = true;
        } catch (error) {
          options.signal.removeEventListener("abort", onAbort);
          session.pendingApprovals.delete(requestId);
          throw error;
        }
      });
    };

    const authorizationInput: Parameters<typeof authorizeClaudeToolUse>[0] = {
      session,
      rolePolicy,
      toolName,
      toolInput: parseClaudeCanonicalJsonObject(toolInput, "claudeToolInput"),
      canonicalizePath,
    };
    if (options.blockedPath) {
      authorizationInput.blockedPath = options.blockedPath;
    }
    const authorization = authorizeClaudeToolUse(authorizationInput);
    return authorization instanceof Promise
      ? authorization.then(handleAuthorization)
      : handleAuthorization(authorization);
  };
};
