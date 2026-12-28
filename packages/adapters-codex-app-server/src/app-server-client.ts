import type {
  CodexAppServerClient,
  CodexAppServerFuzzyFileSearchParams,
  CodexJsonRpcRequest,
  CodexJsonRpcTransport,
  CodexSkillsListParams,
  CodexThreadCompactStartParams,
  CodexThreadForkParams,
  CodexThreadResumeParams,
  CodexThreadSetNameParams,
  CodexThreadStartParams,
  CodexTurnInterruptParams,
  CodexTurnStartParams,
  CodexTurnSteerParams,
} from "./types";
import {
  parseCodexAppServerRequestResult,
  type CodexAppServerClientRequestMap,
} from "@openducktor/contracts";

const requestCodex = async <Method extends CodexJsonRpcRequest["method"]>(
  transport: CodexJsonRpcTransport,
  request: Extract<CodexJsonRpcRequest, { method: Method }>,
  onResponse?: () => void,
): Promise<CodexAppServerClientRequestMap[Method]["result"]> => {
  const result = await transport.request(request, onResponse);
  return parseCodexAppServerRequestResult(request.method, result);
};

export const createCodexAppServerClient = (
  transport: CodexJsonRpcTransport,
): CodexAppServerClient => {
  return {
    async initialize(params) {
      await requestCodex(transport, { method: "initialize", params });
    },
    async configRead(params) {
      return requestCodex(transport, { method: "config/read", params });
    },
    async configRequirementsRead() {
      return requestCodex(transport, { method: "configRequirements/read", params: undefined });
    },
    async experimentalFeatureList(params) {
      return requestCodex(transport, { method: "experimentalFeature/list", params });
    },
    async modelList(params = {}) {
      return requestCodex(transport, { method: "model/list", params });
    },
    async skillsList(params: CodexSkillsListParams) {
      return requestCodex(transport, { method: "skills/list", params });
    },
    async mcpServerStatusList(params) {
      return requestCodex(transport, { method: "mcpServerStatus/list", params });
    },
    async mcpServerOauthLogin(params) {
      return requestCodex(transport, { method: "mcpServer/oauth/login", params });
    },
    async threadStart(params: CodexThreadStartParams) {
      return requestCodex(transport, { method: "thread/start", params });
    },
    async threadSetName(params: CodexThreadSetNameParams) {
      return requestCodex(transport, { method: "thread/name/set", params });
    },
    async threadCompactStart(params: CodexThreadCompactStartParams) {
      return requestCodex(transport, { method: "thread/compact/start", params });
    },
    async threadGoalSet(params) {
      return requestCodex(transport, { method: "thread/goal/set", params });
    },
    async threadGoalClear(params) {
      return requestCodex(transport, { method: "thread/goal/clear", params });
    },
    async threadUnsubscribe(params) {
      return requestCodex(transport, { method: "thread/unsubscribe", params });
    },
    async threadApproveGuardianDeniedAction(params) {
      return requestCodex(transport, { method: "thread/approveGuardianDeniedAction", params });
    },
    async threadSettingsUpdate(params) {
      return requestCodex(transport, { method: "thread/settings/update", params });
    },
    async threadBackgroundTerminalsTerminate(params) {
      return requestCodex(transport, { method: "thread/backgroundTerminals/terminate", params });
    },
    async threadBackgroundTerminalsList(params) {
      return requestCodex(transport, { method: "thread/backgroundTerminals/list", params });
    },
    async threadBackgroundTerminalsClean(params) {
      return requestCodex(transport, { method: "thread/backgroundTerminals/clean", params });
    },
    async threadResume(params: CodexThreadResumeParams, onResponse) {
      // Codex can omit unfinished items from the stream when we request only turn metadata.
      const resume =
        params.excludeTurns && !params.initialTurnsPage
          ? {
              ...params,
              initialTurnsPage: {
                limit: 1,
                sortDirection: "desc" as const,
                itemsView: "full" as const,
              },
            }
          : params;
      return requestCodex(transport, { method: "thread/resume", params: resume }, onResponse);
    },
    async threadFork(params: CodexThreadForkParams) {
      return requestCodex(transport, { method: "thread/fork", params });
    },
    async threadSample(params) {
      return requestCodex(transport, { method: "thread/sample", params });
    },
    async turnSettingsUpdate(params) {
      return requestCodex(transport, { method: "turn/settings/update", params });
    },
    async turnStart(params: CodexTurnStartParams) {
      return requestCodex(transport, { method: "turn/start", params });
    },
    async turnSteer(params: CodexTurnSteerParams) {
      return requestCodex(transport, { method: "turn/steer", params });
    },
    async turnInterrupt(params: CodexTurnInterruptParams) {
      return requestCodex(transport, { method: "turn/interrupt", params });
    },
    async fuzzyFileSearch(params: CodexAppServerFuzzyFileSearchParams) {
      return requestCodex(transport, { method: "fuzzyFileSearch", params });
    },
    async threadRead(params) {
      return requestCodex(transport, { method: "thread/read", params });
    },
    async threadList(params = {}) {
      return requestCodex(transport, { method: "thread/list", params });
    },
    async threadLoadedList(params = {}) {
      return requestCodex(transport, { method: "thread/loaded/list", params });
    },
    async threadTurnsList(params) {
      return requestCodex(transport, { method: "thread/turns/list", params });
    },
    async threadItemsRead(params) {
      return requestCodex(transport, { method: "thread/items/read", params });
    },
    async accountRateLimitsRead() {
      return requestCodex(transport, { method: "account/rateLimits/read", params: null });
    },
  };
};
