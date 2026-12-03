import {
  CODEX_APP_SERVER_SERVER_REQUEST_METHOD,
  type CodexAppServerCommandExecutionApprovalDecision,
  type CodexAppServerJsonValue,
  type CodexAppServerRequestId,
  codexAppServerMcpServerElicitationRequestParamsSchema,
  isCodexAppServerCommandRequestMethod,
  ODT_WORKFLOWS_MCP_SERVER_NAME,
  isCodexAppServerFileMutationRequestMethod,
  isCodexAppServerPermissionRequestMethod,
  type RuntimeApprovalReplyOutcome,
  type RuntimeApprovalRequestType,
} from "@openducktor/contracts";
import type { AgentApprovalMutation, AgentPendingApprovalRequest } from "@openducktor/core";
import {
  CODEX_USER_INPUT_REQUEST_METHOD,
  extractStringField,
  isPlainObject,
} from "./codex-app-server-shared";
import { classifyCodexCommandRequestMutation } from "./codex-command-approvals";
import { classifyCodexPermissionRequestMutation } from "./codex-permission-approvals";
import type { CodexToolQuestion } from "./codex-tool-normalizer";
import type { CodexNotificationRecord, CodexServerRequestRecord } from "./types";

export { codexApprovalResponseForRequest } from "./codex-approval-responses";

const MCP_APPROVAL_KIND_KEY = "codex_approval_kind";
const MCP_APPROVAL_KIND_TOOL_CALL = "mcp_tool_call";
const MCP_APPROVAL_PERSIST_KEY = "persist";
const MCP_APPROVAL_PERSIST_ALWAYS = "always";
const MCP_APPROVAL_PERSIST_SESSION = "session";
const MCP_APPROVAL_TOOL_DESCRIPTION_KEY = "tool_description";
const MCP_APPROVAL_TOOL_PARAMS_KEY = "tool_params";
type CodexJsonObject = Record<string, CodexAppServerJsonValue>;
const MCP_APPROVAL_TOOL_TITLE_KEY = "tool_title";

type SupportedApprovalOutcomes = NonNullable<AgentPendingApprovalRequest["supportedReplyOutcomes"]>;
type PendingApprovalProjection = Omit<
  AgentPendingApprovalRequest,
  "requestId" | "requestInstanceId"
>;
type McpElicitationApprovalProjection = PendingApprovalProjection & {
  metadata: { serverName: string };
};
type LegacyCommandApprovalRequest = Extract<
  CodexServerRequestRecord,
  { method: typeof CODEX_APP_SERVER_SERVER_REQUEST_METHOD.EXEC_COMMAND_APPROVAL }
>;
type CommandExecutionApprovalRequest = Extract<
  CodexServerRequestRecord,
  {
    method: typeof CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_COMMAND_EXECUTION_REQUEST_APPROVAL;
  }
>;
type CodexCommandApprovalRequest = LegacyCommandApprovalRequest | CommandExecutionApprovalRequest;

const APPROVE_ONCE_AND_REJECT = ["approve_once", "reject"] as const satisfies readonly [
  RuntimeApprovalReplyOutcome,
  RuntimeApprovalReplyOutcome,
];
const APPROVE_ONCE_SESSION_AND_REJECT = [
  "approve_once",
  "approve_session",
  "reject",
] as const satisfies readonly RuntimeApprovalReplyOutcome[];

export const classifyCodexRequestMutation = (
  request: CodexServerRequestRecord,
): AgentApprovalMutation => {
  const method = request.method.trim();
  if (isCodexAppServerFileMutationRequestMethod(method)) {
    return "mutating";
  }
  if (request.method === CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_PERMISSIONS_REQUEST_APPROVAL) {
    return classifyCodexPermissionRequestMutation(request);
  }
  if (isCodexCommandApprovalRequest(request)) {
    return classifyCodexCommandRequestMutation(request);
  }
  return "unknown";
};

const classifyApprovalRequestType = (
  request: CodexServerRequestRecord,
): RuntimeApprovalRequestType => {
  if (isCodexAppServerPermissionRequestMethod(request.method)) {
    return "permission_grant";
  }
  if (isCodexAppServerCommandRequestMethod(request.method)) {
    return "command_execution";
  }
  if (isCodexAppServerFileMutationRequestMethod(request.method)) {
    return "file_change";
  }

  const haystack = `${request.method} ${JSON.stringify(request.params ?? {})}`.toLowerCase();
  if (haystack.includes("command") || haystack.includes("exec") || haystack.includes("shell")) {
    return "command_execution";
  }
  if (haystack.includes("file") || haystack.includes("patch") || haystack.includes("write")) {
    return "file_change";
  }
  if (haystack.includes("permission") || haystack.includes("approval")) {
    return "permission_grant";
  }
  return "runtime_tool";
};

const isCodexCommandApprovalRequest = (
  request: CodexServerRequestRecord,
): request is CodexCommandApprovalRequest =>
  request.method === CODEX_APP_SERVER_SERVER_REQUEST_METHOD.EXEC_COMMAND_APPROVAL ||
  request.method === CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_COMMAND_EXECUTION_REQUEST_APPROVAL;

const commandTextFromActions = (commands: readonly string[]): string | null => {
  const presentCommands = commands.filter((command) => command.trim().length > 0);
  return presentCommands.length > 0 ? presentCommands.join("; ") : null;
};

const extractCommandText = (request: CodexCommandApprovalRequest): string | null => {
  if (request.method === CODEX_APP_SERVER_SERVER_REQUEST_METHOD.EXEC_COMMAND_APPROVAL) {
    return (
      commandTextFromActions(request.params.parsedCmd.map((action) => action.cmd)) ??
      (request.params.command.length > 0 ? request.params.command.join(" ") : null)
    );
  }

  return (
    commandTextFromActions(request.params.commandActions?.map((action) => action.command) ?? []) ??
    (request.params.command?.trim() ? request.params.command : null)
  );
};

const extractCommandWorkingDirectory = (request: CodexCommandApprovalRequest): string | null => {
  const workingDirectory = request.params.cwd?.trim();
  return workingDirectory ? workingDirectory : null;
};

const hasNetworkApprovalContext = (request: CodexCommandApprovalRequest): boolean =>
  request.method ===
    CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_COMMAND_EXECUTION_REQUEST_APPROVAL &&
  request.params.networkApprovalContext !== undefined &&
  request.params.networkApprovalContext !== null;

const isNetworkPolicyDecision = (
  decision: CodexAppServerCommandExecutionApprovalDecision,
): boolean => {
  if (
    decision === "accept" ||
    decision === "acceptForSession" ||
    decision === "decline" ||
    decision === "cancel"
  ) {
    return false;
  }
  return "applyNetworkPolicyAmendment" in decision;
};

const commandApprovalSupportedReplyOutcomes = (
  request: CodexCommandApprovalRequest,
): SupportedApprovalOutcomes => {
  if (request.method === CODEX_APP_SERVER_SERVER_REQUEST_METHOD.EXEC_COMMAND_APPROVAL) {
    return [...APPROVE_ONCE_SESSION_AND_REJECT];
  }
  if (
    request.method !==
    CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_COMMAND_EXECUTION_REQUEST_APPROVAL
  ) {
    return [...APPROVE_ONCE_AND_REJECT];
  }

  const decisions = request.params.availableDecisions;
  if (!decisions) {
    if (hasNetworkApprovalContext(request)) {
      return [...APPROVE_ONCE_SESSION_AND_REJECT];
    }
    return [...APPROVE_ONCE_AND_REJECT];
  }

  const outcomes: RuntimeApprovalReplyOutcome[] = [];
  if (decisions.some((decision) => decision === "accept")) {
    outcomes.push("approve_once");
  }
  if (decisions.some((decision) => decision === "acceptForSession")) {
    outcomes.push("approve_session");
  }
  if (
    decisions.some(
      (decision) =>
        decision === "decline" || decision === "cancel" || isNetworkPolicyDecision(decision),
    )
  ) {
    outcomes.push("reject");
  }

  return outcomes.length > 0 ? outcomes : [...APPROVE_ONCE_AND_REJECT];
};

const supportedReplyOutcomesForRequest = (
  request: CodexServerRequestRecord,
): SupportedApprovalOutcomes => {
  if (isCodexCommandApprovalRequest(request)) {
    return commandApprovalSupportedReplyOutcomes(request);
  }
  if (
    request.method === CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_FILE_CHANGE_REQUEST_APPROVAL ||
    request.method === CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_PERMISSIONS_REQUEST_APPROVAL
  ) {
    return [...APPROVE_ONCE_SESSION_AND_REJECT];
  }
  return [...APPROVE_ONCE_AND_REJECT];
};

const commandApprovalFields = (
  request: CodexServerRequestRecord,
): Pick<AgentPendingApprovalRequest, "action" | "command"> => {
  if (!isCodexCommandApprovalRequest(request)) {
    return {};
  }
  const command = extractCommandText(request);
  const workingDirectory = extractCommandWorkingDirectory(request);
  const fields: Pick<AgentPendingApprovalRequest, "action" | "command"> = {
    action: { name: hasNetworkApprovalContext(request) ? "Network access" : "Bash" },
  };
  if (command) {
    fields.command = {
      command,
    };
    if (workingDirectory) {
      fields.command.workingDirectory = workingDirectory;
    }
  }
  return fields;
};

const approvalContentFields = (
  request: CodexServerRequestRecord,
): Pick<AgentPendingApprovalRequest, "details" | "summary" | "title"> => {
  if (isCodexCommandApprovalRequest(request)) {
    const reason = request.params.reason;
    if (hasNetworkApprovalContext(request)) {
      return {
        title: "Network access approval requested",
        summary: reason ?? "Codex wants to access the network from the shell.",
      };
    }
    return {
      title: "Bash approval requested",
      summary: reason ?? "Codex wants to run a shell command.",
    };
  }
  if (request.method === CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_PERMISSIONS_REQUEST_APPROVAL) {
    const { reason } = request.params;
    return {
      title: "Permission approval requested",
      summary: reason ?? "Codex requests additional permissions.",
    };
  }
  if (isCodexAppServerFileMutationRequestMethod(request.method)) {
    return {
      title: "File change approval requested",
      summary: "Codex wants to change files.",
    };
  }

  return {
    title: `Codex ${request.method}`,
    summary: "Codex requested approval.",
    details: JSON.stringify(request.params ?? {}, null, 2),
  };
};

export const toApprovalRequest = (request: CodexServerRequestRecord): PendingApprovalProjection => {
  if (request.id === undefined) {
    throw new Error("Codex app-server approval request is missing an id.");
  }

  return {
    requestType: classifyApprovalRequestType(request),
    ...approvalContentFields(request),
    mutation: classifyCodexRequestMutation(request),
    supportedReplyOutcomes: supportedReplyOutcomesForRequest(request),
    ...commandApprovalFields(request),
  };
};

const mcpToolApprovalMeta = (request: CodexServerRequestRecord) => {
  if (request.method !== CODEX_APP_SERVER_SERVER_REQUEST_METHOD.MCP_SERVER_ELICITATION_REQUEST) {
    return null;
  }
  const params = codexAppServerMcpServerElicitationRequestParamsSchema.parse(request.params);
  if (params.mode !== "form" || !isPlainObject(params._meta)) {
    return null;
  }
  return params._meta[MCP_APPROVAL_KIND_KEY] === MCP_APPROVAL_KIND_TOOL_CALL ? params._meta : null;
};

const mcpToolApprovalSupportsPersistMode = (
  meta: CodexJsonObject,
  expectedMode: typeof MCP_APPROVAL_PERSIST_SESSION | typeof MCP_APPROVAL_PERSIST_ALWAYS,
): boolean => {
  const persist = meta[MCP_APPROVAL_PERSIST_KEY];
  if (persist === expectedMode) {
    return true;
  }
  return Array.isArray(persist) && persist.some((entry) => entry === expectedMode);
};

const mcpToolApprovalSupportedReplyOutcomes = (
  meta: Record<string, CodexAppServerJsonValue>,
): NonNullable<AgentPendingApprovalRequest["supportedReplyOutcomes"]> => {
  const outcomes: NonNullable<AgentPendingApprovalRequest["supportedReplyOutcomes"]> = [
    "approve_once",
  ];
  if (mcpToolApprovalSupportsPersistMode(meta, MCP_APPROVAL_PERSIST_SESSION)) {
    outcomes.push("approve_session");
  }
  if (mcpToolApprovalSupportsPersistMode(meta, MCP_APPROVAL_PERSIST_ALWAYS)) {
    outcomes.push("approve_always");
  }
  outcomes.push("reject");
  return outcomes;
};

export const toMcpElicitationApprovalRequest = (
  request: CodexServerRequestRecord,
): McpElicitationApprovalProjection | null => {
  if (request.method !== CODEX_APP_SERVER_SERVER_REQUEST_METHOD.MCP_SERVER_ELICITATION_REQUEST) {
    return null;
  }
  if (request.id === undefined) {
    throw new Error("Codex MCP elicitation request is missing an id.");
  }

  const meta = mcpToolApprovalMeta(request);
  if (!meta) {
    return null;
  }
  const params = codexAppServerMcpServerElicitationRequestParamsSchema.parse(request.params);

  const toolName =
    extractStringField(meta, [MCP_APPROVAL_TOOL_TITLE_KEY]) ?? `${params.serverName} MCP tool`;
  const toolTitle = extractStringField(meta, [MCP_APPROVAL_TOOL_TITLE_KEY]) ?? toolName;
  const toolDescription = extractStringField(meta, [MCP_APPROVAL_TOOL_DESCRIPTION_KEY]);
  const toolParams = meta[MCP_APPROVAL_TOOL_PARAMS_KEY];

  const approval: McpElicitationApprovalProjection = {
    requestType: "runtime_tool",
    title: "MCP Tool Approval",
    summary: params.message,
    tool: {
      name: toolName,
      title: toolTitle,
    },
    mutation: "unknown",
    // A Workflow designer approval holds for one call only.
    supportedReplyOutcomes:
      params.serverName === ODT_WORKFLOWS_MCP_SERVER_NAME
        ? ["approve_once", "reject"]
        : mcpToolApprovalSupportedReplyOutcomes(meta),
    metadata: {
      serverName: params.serverName,
    },
  };
  if (toolDescription) {
    approval.details = toolDescription;
  }
  if (approval.tool && isPlainObject(toolParams)) {
    approval.tool.input = toolParams;
  }
  return approval;
};

export const codexNotificationTurnId = (notification: CodexNotificationRecord): string | null => {
  switch (notification.method) {
    case "skills/changed":
    case "mcpServer/startupStatus/updated":
    case "mcpServer/oauthLogin/completed":
    case "account/rateLimits/updated":
    case "serverRequest/resolved":
    case "thread/status/changed":
    case "thread/goal/cleared":
      return null;
    case "turn/started":
    case "turn/completed":
      return notification.params.turn.id;
    default:
      return notification.params.turnId;
  }
};

export const codexNotificationThreadId = (notification: CodexNotificationRecord): string | null =>
  notification.method === "skills/changed" || notification.method === "account/rateLimits/updated"
    ? null
    : notification.params.threadId;

export const codexServerRequestTurnId = (request: CodexServerRequestRecord): string | null => {
  switch (request.method) {
    case CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ACCOUNT_CHATGPT_AUTH_TOKENS_REFRESH:
    case CODEX_APP_SERVER_SERVER_REQUEST_METHOD.APPLY_PATCH_APPROVAL:
    case CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ATTESTATION_GENERATE:
    case CODEX_APP_SERVER_SERVER_REQUEST_METHOD.CURRENT_TIME_READ:
    case CODEX_APP_SERVER_SERVER_REQUEST_METHOD.EXEC_COMMAND_APPROVAL:
      return null;
    default:
      return request.params.turnId;
  }
};

export const codexServerRequestThreadId = (request: CodexServerRequestRecord): string | null => {
  switch (request.method) {
    case CODEX_APP_SERVER_SERVER_REQUEST_METHOD.APPLY_PATCH_APPROVAL:
    case CODEX_APP_SERVER_SERVER_REQUEST_METHOD.EXEC_COMMAND_APPROVAL:
      return request.params.conversationId;
    case CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ACCOUNT_CHATGPT_AUTH_TOKENS_REFRESH:
    case CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ATTESTATION_GENERATE:
    case CODEX_APP_SERVER_SERVER_REQUEST_METHOD.CURRENT_TIME_READ:
      return null;
    default:
      return request.params.threadId;
  }
};

export const codexTurnKey = (threadId: string, turnId: string): string => `${threadId}:${turnId}`;

type CodexQuestionRequest = Extract<
  CodexServerRequestRecord,
  { method: typeof CODEX_USER_INPUT_REQUEST_METHOD }
>;

export const parseQuestionRequest = (request: CodexQuestionRequest) => {
  if (request.params.questions.length === 0) {
    throw new Error("Codex app-server question request must include questions.");
  }

  const questionIds = request.params.questions.map(({ id }) => id);
  const questions = request.params.questions.map((rawQuestion) => {
    const question: CodexToolQuestion = {
      header: rawQuestion.header,
      question: rawQuestion.question,
      options: rawQuestion.options ?? [],
    };
    if (rawQuestion.isOther) {
      question.custom = true;
    }
    if (rawQuestion.isSecret) {
      question.secret = true;
    }
    return question;
  });

  return {
    request: {
      questions,
    },
    threadId: request.params.threadId,
    turnId: request.params.turnId,
    questionIds,
    serverRequestId: request.id,
  } satisfies {
    request: Omit<
      import("@openducktor/core").AgentPendingQuestionRequest,
      "requestId" | "requestInstanceId"
    >;
    threadId: string;
    turnId: string;
    questionIds: string[];
    serverRequestId: CodexAppServerRequestId;
  };
};
