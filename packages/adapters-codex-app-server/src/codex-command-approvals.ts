import {
  CODEX_APP_SERVER_SERVER_REQUEST_METHOD,
  type CodexAppServerCommandAction,
  type CodexAppServerLegacyParsedCommand,
} from "@openducktor/contracts";
import type { AgentApprovalMutation } from "@openducktor/core";
import { grantsFileWrite } from "./codex-permission-approvals";
import type { CodexServerRequestRecord } from "./types";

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
export type CodexCommandApprovalRequest =
  | LegacyCommandApprovalRequest
  | CommandExecutionApprovalRequest;

const hasNetworkApprovalContext = (request: CommandExecutionApprovalRequest): boolean =>
  request.params.networkApprovalContext !== undefined &&
  request.params.networkApprovalContext !== null;

const hasAdditionalNetworkPermissions = (
  profile: CommandExecutionApprovalRequest["params"]["additionalPermissions"],
): boolean => profile?.network != null;

const classifyCommandAction = (
  action: CodexAppServerCommandAction | CodexAppServerLegacyParsedCommand,
): AgentApprovalMutation => {
  switch (action.type) {
    case "read":
    case "listFiles":
    case "list_files":
    case "search":
      return "read_only";
    case "unknown":
      return "unknown";
  }
};

const classifyCommandActions = (
  actions:
    | readonly CodexAppServerCommandAction[]
    | readonly CodexAppServerLegacyParsedCommand[]
    | null
    | undefined,
): AgentApprovalMutation => {
  if (!actions || actions.length === 0) {
    return "unknown";
  }

  return actions.every((action) => classifyCommandAction(action) === "read_only")
    ? "read_only"
    : "unknown";
};

export const classifyCodexCommandRequestMutation = (
  request: CodexCommandApprovalRequest,
): AgentApprovalMutation => {
  if (request.method === CODEX_APP_SERVER_SERVER_REQUEST_METHOD.EXEC_COMMAND_APPROVAL) {
    return classifyCommandActions(request.params.parsedCmd);
  }

  if (grantsFileWrite(request.params.additionalPermissions?.fileSystem)) {
    return "mutating";
  }
  if (
    hasNetworkApprovalContext(request) ||
    hasAdditionalNetworkPermissions(request.params.additionalPermissions)
  ) {
    return "unknown";
  }

  if (request.params.commandActions?.length === 0) {
    return "mutating";
  }

  return classifyCommandActions(request.params.commandActions);
};
