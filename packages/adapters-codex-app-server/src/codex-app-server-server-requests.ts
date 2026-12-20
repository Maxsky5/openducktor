import { ODT_MCP_TOOL_NAMES } from "@openducktor/contracts";
import {
  type AgentEvent,
  normalizeOdtWorkflowToolName,
  type WorkflowRolePolicyResolver,
} from "@openducktor/core";
import { codexServerRequestKey } from "./codex-app-server-approvals";
import {
  classifyCodexRequestMutation,
  codexApprovalResponseForRequest,
  codexServerRequestThreadId,
  codexServerRequestTurnId,
  parseQuestionRequest,
  toApprovalRequest,
  toMcpElicitationApprovalRequest,
} from "./codex-app-server-requests";
import { type ActiveCodexTurn, CODEX_USER_INPUT_REQUEST_METHOD } from "./codex-app-server-shared";
import type { CodexPendingInputState } from "./codex-pending-input-state";
import {
  type CodexSubagentLinkState,
  type CodexSubagentRoute,
  codexSubagentRouteEventFields,
} from "./codex-subagent-link-state";
import {
  requireNormalizedCodexToolInvocation,
  toCodexToolQuestions,
} from "./codex-tool-normalizer";
import type {
  CodexServerRequestRecord,
  CodexServerRequestResponder,
  CodexSessionState,
} from "./types";

type TrustedOdtToolDecision =
  | { kind: "unmanaged" }
  | { kind: "allow" }
  | { kind: "reject"; reason: string };

const ODT_MCP_TOOL_NAME_SET = new Set<string>(ODT_MCP_TOOL_NAMES);

const decideTrustedOdtTool = (
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver,
  session: CodexSessionState,
  serverName: string,
  toolName: string | undefined,
): TrustedOdtToolDecision => {
  const association = session.summary.sessionAssociation;
  if (association.kind !== "unbound" && association.subagent) {
    return serverName === "openducktor" &&
      association.subagent.binding.mcpTools.some((tool) => tool === toolName)
      ? { kind: "allow" }
      : { kind: "reject", reason: "the parent does not authorize this MCP tool" };
  }
  if (serverName !== "openducktor") {
    return { kind: "unmanaged" };
  }

  const sessionAssociation = session.summary.sessionAssociation;
  if (sessionAssociation.kind === "repository") {
    if (toolName && ODT_MCP_TOOL_NAME_SET.has(toolName)) {
      return { kind: "allow" };
    }
    return {
      kind: "reject",
      reason: "the trusted OpenDucktor MCP request did not identify a supported tool",
    };
  }
  if (sessionAssociation.kind !== "workflow") {
    return {
      kind: "reject",
      reason: `the ${sessionAssociation.kind} session context cannot use workflow tools`,
    };
  }

  const workflowTool = toolName ? normalizeOdtWorkflowToolName(toolName) : null;
  if (!workflowTool) {
    return {
      kind: "reject",
      reason: "the trusted OpenDucktor MCP request did not identify a supported workflow tool",
    };
  }

  const { tools } = resolveWorkflowRolePolicy({
    ...sessionAssociation,
    externalSessionId: session.summary.externalSessionId,
  });
  if (tools.some((candidate) => candidate === workflowTool)) {
    return { kind: "allow" };
  }
  return {
    kind: "reject",
    reason: `role '${sessionAssociation.role}' is not allowed to use ${workflowTool}`,
  };
};

export type CodexServerRequestHandlerContext = {
  respondServerRequest: CodexServerRequestResponder;
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver;
  pendingInput: CodexPendingInputState;
  activeTurnsBySessionId: Map<string, ActiveCodexTurn>;
  subagents: CodexSubagentLinkState;
  sessionForThreadId(threadId: string): CodexSessionState | undefined;
  bindActiveTurnId(activeTurn: ActiveCodexTurn, turnId: string, startedAtMs?: number): void;
  emitSessionEvent(externalSessionId: string, event: AgentEvent): void;
  emitRetainedSessionFailure(session: CodexSessionState, message: string): void;
  emitRoutedRequestEvent?(targetSession: CodexSessionState, event: AgentEvent): void;
};

type RequestRouteContext = {
  ownerThreadId: string;
  ownerSession?: CodexSessionState;
  policySession: CodexSessionState;
  runtimeId: string;
  route: CodexSubagentRoute | null;
};

type PendingRequestEvent = Extract<
  AgentEvent,
  { type: "approval_required" | "question_required" | "assistant_part" }
>;

const resolveRequestRouteContext = (
  context: CodexServerRequestHandlerContext,
  session: CodexSessionState,
  rawRequest: CodexServerRequestRecord,
): RequestRouteContext => {
  const ownerThreadId = codexServerRequestThreadId(rawRequest) ?? session.threadId;
  const ownerSession =
    context.sessionForThreadId(ownerThreadId) ??
    (ownerThreadId === session.threadId ? session : undefined);
  const route = context.subagents.routeForChild(ownerThreadId, session.runtimeId);
  if (route?.runtimeId && route.runtimeId !== session.runtimeId) {
    throw new Error(
      `Cannot handle Codex server request for thread '${ownerThreadId}' from runtime '${session.runtimeId}' because its subagent route belongs to runtime '${route.runtimeId}'.`,
    );
  }
  const parentSession = route
    ? (context.sessionForThreadId(route.parentExternalSessionId) ??
      (route.parentExternalSessionId === session.threadId ? session : undefined))
    : undefined;
  if (ownerSession && ownerSession.runtimeId !== session.runtimeId) {
    throw new Error(
      `Cannot handle Codex server request for thread '${ownerThreadId}' from runtime '${session.runtimeId}' because the owner session belongs to runtime '${ownerSession.runtimeId}'.`,
    );
  }
  if (parentSession && parentSession.runtimeId !== session.runtimeId) {
    throw new Error(
      `Cannot handle Codex server request for thread '${ownerThreadId}' from runtime '${session.runtimeId}' because the parent session belongs to runtime '${parentSession.runtimeId}'.`,
    );
  }
  const policySession = parentSession ?? ownerSession ?? session;
  const routeContext: RequestRouteContext = {
    ownerThreadId,
    policySession,
    runtimeId: ownerSession?.runtimeId ?? policySession.runtimeId,
    route,
  };
  if (ownerSession) {
    routeContext.ownerSession = ownerSession;
  }
  return routeContext;
};

const emitPendingEvent = (
  context: CodexServerRequestHandlerContext,
  routeContext: RequestRouteContext,
  event: PendingRequestEvent,
  targetSession?: CodexSessionState,
): void => {
  const routedEvent =
    event.type === "assistant_part"
      ? event
      : {
          ...event,
          ...codexSubagentRouteEventFields(routeContext.route),
        };
  if (targetSession && context.emitRoutedRequestEvent) {
    context.emitRoutedRequestEvent(targetSession, {
      ...routedEvent,
      externalSessionId: routeContext.ownerThreadId,
    });
    return;
  }
  if (routeContext.ownerSession) {
    context.emitSessionEvent(routeContext.ownerThreadId, {
      ...routedEvent,
      externalSessionId: routeContext.ownerThreadId,
    });
  }
  if (
    routeContext.route &&
    context.sessionForThreadId(routeContext.route.parentExternalSessionId)
  ) {
    context.emitSessionEvent(routeContext.route.parentExternalSessionId, {
      ...routedEvent,
      externalSessionId: routeContext.route.parentExternalSessionId,
    });
  }
};

export const handleCodexServerRequest = async (
  context: CodexServerRequestHandlerContext,
  session: CodexSessionState,
  rawRequest: CodexServerRequestRecord,
  handledRequestKeys: Set<string>,
  requestReceivedAtMs?: number,
  targetSession?: CodexSessionState,
): Promise<boolean> => {
  const requestId = rawRequest.id;
  const requestKey = requestId !== undefined ? codexServerRequestKey(requestId) : undefined;
  if (requestKey && handledRequestKeys.has(requestKey)) {
    return false;
  }

  const markHandled = (): void => {
    if (requestKey) {
      handledRequestKeys.add(requestKey);
    }
  };
  const forgetHandled = (): void => {
    if (requestKey) {
      handledRequestKeys.delete(requestKey);
    }
  };
  const runWhileHandled = (operation: () => void, rollback?: () => void): void => {
    markHandled();
    try {
      operation();
    } catch (error) {
      rollback?.();
      forgetHandled();
      throw error;
    }
  };

  if (rawRequest.method.trim().length === 0) {
    throw new Error("Codex app-server server request is missing method.");
  }

  const routeContext = resolveRequestRouteContext(context, session, rawRequest);
  if (!routeContext.ownerSession && !routeContext.route) {
    throw new Error(
      `Cannot handle Codex server request '${rawRequest.method}' for thread '${routeContext.ownerThreadId}' from session '${session.threadId}' because there is no known session or subagent route for the request owner.`,
    );
  }
  const requestTurnId = codexServerRequestTurnId(rawRequest);
  const activeTurn =
    context.activeTurnsBySessionId.get(routeContext.ownerThreadId) ??
    (routeContext.ownerThreadId === routeContext.policySession.threadId
      ? context.activeTurnsBySessionId.get(routeContext.policySession.threadId)
      : undefined);
  if (requestTurnId && activeTurn) {
    context.bindActiveTurnId(activeTurn, requestTurnId, requestReceivedAtMs);
  }

  const mcpElicitationApproval = toMcpElicitationApprovalRequest(rawRequest);
  if (mcpElicitationApproval) {
    if (requestId === undefined) {
      throw new Error("Codex MCP elicitation request is missing an id.");
    }

    const workflowToolDecision = decideTrustedOdtTool(
      context.resolveWorkflowRolePolicy,
      routeContext.policySession,
      mcpElicitationApproval.metadata.serverName,
      mcpElicitationApproval.tool?.name,
    );
    if (workflowToolDecision.kind === "reject") {
      markHandled();
      try {
        await context.respondServerRequest(
          routeContext.runtimeId,
          requestId,
          codexApprovalResponseForRequest({
            outcome: "reject",
            request: rawRequest,
            message: `Codex MCP request '${mcpElicitationApproval.tool?.name}' was rejected because ${workflowToolDecision.reason}.`,
          }),
          undefined,
        );
      } catch (error) {
        forgetHandled();
        throw error;
      }
      context.emitRetainedSessionFailure(
        routeContext.policySession,
        `Rejected Codex MCP request '${mcpElicitationApproval.tool?.name}' because ${workflowToolDecision.reason}.`,
      );
      return false;
    }
    if (workflowToolDecision.kind === "allow") {
      markHandled();
      try {
        await context.respondServerRequest(
          routeContext.runtimeId,
          requestId,
          codexApprovalResponseForRequest({ outcome: "approve_once", request: rawRequest }),
          undefined,
        );
      } catch (error) {
        forgetHandled();
        throw error;
      }
      return false;
    }

    let registeredRequestId: string | null = null;
    runWhileHandled(
      () => {
        const approvalInput: Parameters<typeof context.pendingInput.addApproval>[0] = {
          runtimeId: routeContext.runtimeId,
          threadId: routeContext.ownerThreadId,
          nativeRequest: rawRequest,
          request: mcpElicitationApproval,
        };
        if (routeContext.route) {
          approvalInput.route = routeContext.route;
        }
        const registration = context.pendingInput.addApproval(approvalInput);
        if (!registration.isNew) {
          return;
        }
        registeredRequestId = registration.entry.request.requestId;
        emitPendingEvent(
          context,
          routeContext,
          {
            ...registration.entry.request,
            type: "approval_required",
            externalSessionId: routeContext.ownerThreadId,
            timestamp: new Date().toISOString(),
          },
          targetSession,
        );
      },
      () => {
        if (registeredRequestId) {
          context.pendingInput.resolveApproval(registeredRequestId, routeContext.runtimeId);
        }
      },
    );
    return true;
  }

  if (rawRequest.method === CODEX_USER_INPUT_REQUEST_METHOD) {
    const parsed = parseQuestionRequest(rawRequest);
    if (parsed.threadId !== routeContext.ownerThreadId) {
      throw new Error(
        `Codex question request thread '${parsed.threadId}' does not match request owner '${routeContext.ownerThreadId}'.`,
      );
    }
    if (activeTurn) {
      context.bindActiveTurnId(activeTurn, parsed.turnId, requestReceivedAtMs);
    }
    const questions = toCodexToolQuestions(parsed.request.questions);
    const questionInput = { questions };
    let registeredRequestId: string | null = null;
    runWhileHandled(
      () => {
        const questionEntry: Parameters<typeof context.pendingInput.addQuestion>[0] = {
          runtimeId: routeContext.runtimeId,
          threadId: routeContext.ownerThreadId,
          nativeRequest: rawRequest,
          request: parsed.request,
          questionIds: parsed.questionIds,
          input: questionInput,
        };
        if (routeContext.route) {
          questionEntry.route = routeContext.route;
        }
        const registration = context.pendingInput.addQuestion(questionEntry);
        if (!registration.isNew) {
          return;
        }
        registeredRequestId = registration.entry.request.requestId;
        const question = registration.entry.request;
        const questionToolCallId = question.requestId;
        emitPendingEvent(
          context,
          routeContext,
          {
            ...question,
            type: "question_required",
            externalSessionId: routeContext.ownerThreadId,
            timestamp: new Date().toISOString(),
          },
          targetSession,
        );
        emitPendingEvent(
          context,
          routeContext,
          {
            type: "assistant_part",
            externalSessionId: routeContext.ownerThreadId,
            timestamp: new Date().toISOString(),
            part: requireNormalizedCodexToolInvocation({
              messageId: `codex-question-${questionToolCallId}`,
              partId: `codex-question-${questionToolCallId}`,
              callId: questionToolCallId,
              rawToolName: "request_user_input",
              status: "running",
              input: questionInput,
              metadata: {
                codexServerRequest: true,
                questions,
              },
            }),
          },
          targetSession,
        );
      },
      () => {
        if (registeredRequestId) {
          context.pendingInput.resolveQuestion(registeredRequestId, routeContext.runtimeId);
        }
      },
    );
    return true;
  }

  if (rawRequest.method !== "item/tool/call") {
    if (requestId === undefined) {
      throw new Error(`Codex app-server server request '${rawRequest.method}' is missing an id.`);
    }
    const requestMutation = classifyCodexRequestMutation(rawRequest);
    const policyAssociation = routeContext.policySession.summary.sessionAssociation;
    if (
      policyAssociation.kind === "workflow" &&
      !policyAssociation.subagent &&
      context.resolveWorkflowRolePolicy({
        ...policyAssociation,
        externalSessionId: routeContext.policySession.summary.externalSessionId,
      }).readOnly &&
      requestMutation === "read_only"
    ) {
      markHandled();
      try {
        await context.respondServerRequest(
          routeContext.runtimeId,
          requestId,
          codexApprovalResponseForRequest({ outcome: "approve_once", request: rawRequest }),
          undefined,
        );
      } catch (error) {
        forgetHandled();
        throw error;
      }
      return false;
    }

    const parsedApproval = toApprovalRequest(rawRequest);
    let registeredRequestId: string | null = null;
    runWhileHandled(
      () => {
        const approvalInput: Parameters<typeof context.pendingInput.addApproval>[0] = {
          runtimeId: routeContext.runtimeId,
          threadId: routeContext.ownerThreadId,
          nativeRequest: rawRequest,
          request: parsedApproval,
        };
        if (routeContext.route) {
          approvalInput.route = routeContext.route;
        }
        const registration = context.pendingInput.addApproval(approvalInput);
        if (!registration.isNew) {
          return;
        }
        registeredRequestId = registration.entry.request.requestId;
        emitPendingEvent(
          context,
          routeContext,
          {
            ...registration.entry.request,
            type: "approval_required",
            externalSessionId: routeContext.ownerThreadId,
            timestamp: new Date().toISOString(),
          },
          targetSession,
        );
      },
      () => {
        if (registeredRequestId) {
          context.pendingInput.resolveApproval(registeredRequestId, routeContext.runtimeId);
        }
      },
    );
    return true;
  }

  if (requestId === undefined) {
    throw new Error("Codex app-server tool request is missing an id.");
  }

  // Dynamic Codex tool calls are never approved here; OpenDucktor workflow tools are exposed
  // through MCP so role-specific approval handling is intentionally bypassed for this method.
  markHandled();
  try {
    await context.respondServerRequest(
      routeContext.runtimeId,
      requestId,
      {
        contentItems: [
          {
            type: "inputText",
            text: "OpenDucktor workflow tools are provided through the openducktor MCP server, not Codex dynamic tools.",
          },
        ],
        success: false,
      },
      undefined,
    );
  } catch (error) {
    forgetHandled();
    throw error;
  }
  context.emitRetainedSessionFailure(
    routeContext.policySession,
    "Rejected Codex dynamic tool request because OpenDucktor workflow tools must use MCP.",
  );
  return false;
};
