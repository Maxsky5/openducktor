import { toClaudeEffort } from "./claude-effort";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { HookCallback, McpServerConfig, Options } from "@anthropic-ai/claude-agent-sdk";
import {
  type ClaudePolicyFields,
  CLAUDE_RUNTIME_DESCRIPTOR,
  MODEL_DELEGATION_GUIDANCE,
  modelMentions,
  ODT_WORKFLOW_DESIGNER_APPROVAL_TOOL_NAMES,
  ODT_WORKFLOWS_MCP_SERVER_NAME,
  type SessionMcpNotice,
  toClaudeOdtToolId,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { errorMessage, HostOperationError, HostValidationError } from "../../effect/host-errors";
import { sanitizeChildProcessEnvironment } from "../../infrastructure/process/process-environment";
import {
  buildOpenDucktorMcpBridgeEnvironment,
  OPENDUCKTOR_MCP_RUNTIME_SESSION_ID_ENV,
  type OpenDucktorMcpBridgeConnection,
} from "../mcp/openducktor-mcp-environment";
import { createClaudeCanUseTool, delegatedClaudeTools } from "./claude-agent-sdk-permissions";
import { planClaudeSessionMcpOverrides } from "./claude-agent-sdk-session-mcp";
import { toClaudeFastMode } from "./claude-agent-sdk-session-model";
import { createClaudePostToolUseHook } from "./claude-agent-sdk-post-tool-use-hook";
import { createClaudePreToolUseHook } from "./claude-agent-sdk-pre-tool-use-hook";
import {
  CLAUDE_ASK_USER_QUESTION_DIALOG_KINDS,
  createClaudeUserDialogHandler,
} from "./claude-agent-sdk-questions";
import type {
  ClaudeAgentSdkEventEmitter,
  ClaudeSessionContext,
  ClaudeSessionInput,
  CreateClaudeAgentSdkServiceInput,
} from "./claude-agent-sdk-types";
import { toWorkflowsMcpEnvironment, type WorkflowRolePolicy } from "@openducktor/core";
import { usesClaudeWorkflowsMcp } from "./claude-agent-sdk-session-policy";
import { claudeWorkflowScope } from "./claude-agent-sdk-utils";
import { withOpenDucktorClaudeCodeEnv } from "./claude-code-process-env";
import { createClaudeProfileProcessSpawner } from "./claude-agent-sdk-native-process";
import { defaultDirectClaudeSdkHelpers } from "./claude-sdk-helper-client";
import { getDisabledTools } from "./claude-tool-availability";

export type ClaudeAgentSdkOptionsDependencies = {
  claudeExecutablePath: string;
  mcpBridgeConnection: OpenDucktorMcpBridgeConnection;
  mcpCommand: string[];
};

/**
 * Private bundled CLI switch. It is absent from the public SDK type contract,
 * so the Claude adapter keeps it behind the native continuation admission check.
 */
export const CLAUDE_CODE_RESUME_INTERRUPTED_TURN_ENV = "CLAUDE_CODE_RESUME_INTERRUPTED_TURN";

export const CLAUDE_CODE_RESUME_INTERRUPTED_TURN_MAX_AGE_MS_ENV =
  "CLAUDE_CODE_RESUME_INTERRUPTED_TURN_MAX_AGE_MS";

/**
 * Emit public session-state frames. The SDK filters its own host-only frames.
 */
export const CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS_ENV = "CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS";

type BuildClaudeAgentSdkOptionsInput = {
  input: ClaudeSessionInput;
  session: ClaudeSessionContext;
  sessionOptions: Partial<Options>;
  serviceInput: CreateClaudeAgentSdkServiceInput;
  now: () => string;
  randomId: () => string;
  emit: ClaudeAgentSdkEventEmitter;
  resolvedDependencies: ClaudeAgentSdkOptionsDependencies;
  resumeInterruptedTurn?: boolean;
  preserveNativeSettings?: boolean;
  claudePolicy?: ClaudePolicyFields | null;
};

const CLAUDE_OPENDUCKTOR_MCP_TOKEN_FILE_ENV = "ODT_HOST_TOKEN_FILE";
/** Claude asks the user before each call of these tools, also when a user rule allows it. */
const CLAUDE_WORKFLOW_DESIGNER_ASK_RULES = ODT_WORKFLOW_DESIGNER_APPROVAL_TOOL_NAMES.map((tool) =>
  toClaudeOdtToolId(ODT_WORKFLOWS_MCP_SERVER_NAME, tool),
);
const buildClaudeOpenDucktorRuntimePrompt = (workingDirectory: string): string =>
  `OpenDucktor starts this Claude Code session with cwd set to ${workingDirectory}. Use relative paths and do not prefix Bash commands with cd ${workingDirectory}; only change directories when that is the actual task.`;

// Claude reads the system prompt at launch. Repository chats can select models on later turns.
const guideModelMentions: HookCallback = async (input) => {
  if (input.hook_event_name !== "UserPromptSubmit" || !modelMentions(input.prompt).length)
    return {};
  return {
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: MODEL_DELEGATION_GUIDANCE,
    },
  };
};

export const buildClaudeAgentSdkBaseOptions = ({
  claudeExecutablePath,
  cwd,
  processEnv,
  profileArguments,
  redact,
  resumeInterruptedTurn = false,
}: {
  claudeExecutablePath: string;
  cwd: string;
  processEnv?: NodeJS.ProcessEnv | undefined;
  profileArguments?: readonly string[] | undefined;
  redact?: ((text: string) => string) | undefined;
  resumeInterruptedTurn?: boolean;
}): Options => {
  const inheritedEnv = sanitizeChildProcessEnvironment(processEnv ?? {});
  // Inherited resume switches can start a hidden continuation.
  delete inheritedEnv[CLAUDE_CODE_RESUME_INTERRUPTED_TURN_ENV];
  delete inheritedEnv[CLAUDE_CODE_RESUME_INTERRUPTED_TURN_MAX_AGE_MS_ENV];
  const env = {
    ...withOpenDucktorClaudeCodeEnv(inheritedEnv, "openducktor"),
    [CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS_ENV]: "1",
  };
  const options: Options = {
    cwd,
    env: resumeInterruptedTurn
      ? {
          ...env,
          [CLAUDE_CODE_RESUME_INTERRUPTED_TURN_ENV]: "1",
          // Explicit Resume must work after the CLI's six-hour API-error limit.
          // Zero keeps the default limit.
          [CLAUDE_CODE_RESUME_INTERRUPTED_TURN_MAX_AGE_MS_ENV]: String(Number.MAX_SAFE_INTEGER),
        }
      : env,
    skills: "all",
    tools: { type: "preset", preset: "claude_code" },
  };
  if ((profileArguments && profileArguments.length > 0) || redact) {
    options.spawnClaudeCodeProcess = createClaudeProfileProcessSpawner({
      profileArguments,
      redact,
    });
  }
  applyClaudeCodeExecutablePath(options, claudeExecutablePath);
  return options;
};

export type BuiltClaudeAgentSdkOptions = {
  readonly options: Options;
  readonly mcpNotices: ReadonlyArray<SessionMcpNotice>;
};

export const buildClaudeAgentSdkOptions = async ({
  emit,
  input,
  now,
  randomId,
  resolvedDependencies,
  preserveNativeSettings,
  claudePolicy,
  resumeInterruptedTurn,
  serviceInput,
  session,
  sessionOptions,
}: BuildClaudeAgentSdkOptionsInput): Promise<BuiltClaudeAgentSdkOptions> => {
  const workflowScope = claudeWorkflowScope(input);
  const binding = input.sessionScope.subagent?.binding;
  const rolePolicy =
    binding?.rolePolicy ??
    (workflowScope === null
      ? null
      : serviceInput.resolveWorkflowRolePolicy({
          ...workflowScope,
          externalSessionId: session.externalSessionId,
        }));
  const workflowDesigner = usesClaudeWorkflowsMcp(input.sessionScope);
  session.disabledTools = getDisabledTools(claudePolicy?.toolAvailability);
  const [mcpServers, resolvedSettings] = await Promise.all([
    buildClaudeMcpServers({
      resolvedDependencies,
      serviceInput,
      session,
      rolePolicy,
      workflowDesigner,
    }),
    (serviceInput.sdkHelpers ?? defaultDirectClaudeSdkHelpers).resolveSettings({
      cwd: input.workingDirectory,
    }),
  ]);
  const overlay = claudePolicy;
  const permissionMode = overlay?.permissionMode;
  const model = input.model;
  const readOnlyWorkflowRole = rolePolicy?.readOnly === true;
  const systemPrompt = [
    "systemPrompt" in input && input.systemPrompt ? input.systemPrompt : null,
    buildClaudeOpenDucktorRuntimePrompt(input.workingDirectory),
  ]
    .filter((entry): entry is string => entry !== null && entry.trim().length > 0)
    .join("\n\n");
  const postToolUseHook = createClaudePostToolUseHook({
    session,
    now,
    emit: (event) => emit(session, event),
  });
  const hooks: NonNullable<Options["hooks"]> = {
    PreToolUse: [{ hooks: [createClaudePreToolUseHook({ session, rolePolicy })] }],
    PostToolUse: [{ hooks: [postToolUseHook] }],
    PostToolUseFailure: [{ hooks: [postToolUseHook] }],
  };
  if (input.sessionScope.kind === "repository" && !binding) {
    hooks.UserPromptSubmit = [{ hooks: [guideModelMentions] }];
  }
  const { dynamicMcpServers, deniedMcpServers, mcpNotices } = planClaudeSessionMcpOverrides({
    mcpPlan: binding ? undefined : input.mcpPlan,
    readRuntimeVersion: serviceInput.readRuntimeVersion,
  });
  Object.assign(mcpServers, dynamicMcpServers);

  const options: Options = {
    ...buildClaudeAgentSdkBaseOptions({
      claudeExecutablePath: resolvedDependencies.claudeExecutablePath,
      cwd: input.workingDirectory,
      processEnv: serviceInput.processEnv,
      resumeInterruptedTurn: resumeInterruptedTurn === true,
    }),
    additionalDirectories: [input.workingDirectory],
    ...sessionOptions,
    abortController: session.abortController,
    forwardSubagentText: true,
    includePartialMessages: true,
    hooks,
    mcpServers,
    // Claude Code before 2.1.332 cannot read servers from the initialize request. Use initialize
    // delivery only when enabling user `.mcp.json` entries so their secrets never enter `argv`.
    mcpServersDelivery: Object.keys(dynamicMcpServers).length > 0 ? "initialize" : "argv",
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      append: systemPrompt,
      // Claude renders the current built-in instructions for each request. It does not reuse the
      // prompt that it recorded on the first request.
      ...((workflowDesigner || binding) && { snapshot: false }),
    },
    canUseTool: createClaudeCanUseTool({ session, rolePolicy, now, randomId, emit }),
    onUserDialog: createClaudeUserDialogHandler({
      session,
      now,
      randomId,
      emit,
    }),
    supportedDialogKinds: [...CLAUDE_ASK_USER_QUESTION_DIALOG_KINDS],
    toolConfig: {
      askUserQuestion: { previewFormat: "markdown" },
    },
    agentProgressSummaries: true,
    // Claude predicts the next prompt after each turn and keeps its own suppressions.
    promptSuggestions: serviceInput.composerPredictionsEnabled(),
    // The CLI echoes each user message when its turn reads it. That echo admits input on a CLI
    // that has no `command_lifecycle` frames, and it marks a steered message read.
    extraArgs: { "replay-user-messages": null },
  };
  if (
    !workflowDesigner &&
    !binding &&
    (preserveNativeSettings ||
      (sessionOptions.resume &&
        !sessionOptions.forkSession &&
        !("parentExternalSessionId" in input) &&
        input.sessionScope?.kind === "repository" &&
        !("systemPrompt" in input && input.systemPrompt)))
  ) {
    delete options.systemPrompt;
  }
  const nativePreservation =
    claudePolicy === null || (claudePolicy === undefined && preserveNativeSettings);
  // The supported SDK leaves an omitted mode to Claude Code's native settings and policy.
  if (permissionMode === undefined) delete options.permissionMode;
  else options.permissionMode = permissionMode;
  const managedSandbox = resolvedSettings.sources.findLast((source) => source.source === "managed")
    ?.settings.sandbox;
  const sandboxEnabled =
    managedSandbox?.enabled ??
    overlay?.sandbox?.enabled ??
    resolvedSettings.effective.sandbox?.enabled;
  if (!nativePreservation && sandboxEnabled && managedSandbox?.failIfUnavailable === false)
    throw new HostValidationError({
      field: "sandbox.failIfUnavailable",
      message:
        "Managed Claude settings permit execution when isolation is unavailable. Ask your administrator to set sandbox.failIfUnavailable to true before launching an enabled sandbox.",
    });
  const settings: Exclude<Options["settings"], string | undefined> = {};
  if (overlay?.permissions) {
    const permissions: NonNullable<typeof settings.permissions> = {};
    for (const action of ["allow", "ask", "deny"] as const) {
      const rules = overlay.permissions[action];
      if (rules !== undefined) permissions[action] = rules;
    }
    settings.permissions = permissions;
  }
  if (workflowDesigner) {
    const permissions = settings.permissions ?? {};
    permissions.ask = [...(permissions.ask ?? []), ...CLAUDE_WORKFLOW_DESIGNER_ASK_RULES];
    settings.permissions = permissions;
  }
  if (model) settings.fastMode = toClaudeFastMode(model);
  if (deniedMcpServers.length > 0) settings.deniedMcpServers = deniedMcpServers;
  if (Object.keys(settings).length > 0) options.settings = settings;
  // Enforce failure on unsupported isolation, including an inherited enabled sandbox.
  if (!nativePreservation) {
    const sandbox = structuredClone(overlay?.sandbox ?? {});
    const path = (value: string) =>
      isAbsolute(value) || value.startsWith("~/") ? value : resolve(input.workingDirectory, value);
    if (sandbox.filesystem) {
      for (const key of ["allowWrite", "denyWrite", "denyRead", "allowRead"] as const) {
        if (sandbox.filesystem[key]) sandbox.filesystem[key] = sandbox.filesystem[key].map(path);
      }
    }
    if (sandbox.network?.allowUnixSockets)
      sandbox.network.allowUnixSockets = sandbox.network.allowUnixSockets.map(path);
    options.sandbox = { ...sandbox, failIfUnavailable: true };
  }
  if (options.permissionMode === "bypassPermissions") {
    options.allowDangerouslySkipPermissions = true;
  }
  if (model?.modelId) {
    options.model = model.modelId;
  }
  if (model?.variant) options.effort = toClaudeEffort(model.variant);
  if (model?.profileId) {
    options.agent = model.profileId;
  }
  const disallowedTools = new Set(session.disabledTools);
  if (readOnlyWorkflowRole)
    for (const name of CLAUDE_RUNTIME_DESCRIPTOR.readOnlyRoleBlockedTools)
      disallowedTools.add(name);
  if (disallowedTools.size) options.disallowedTools = [...disallowedTools];
  if (binding) {
    options.strictMcpConfig = true;
    options.verbatimPrompts = true;
    options.skills = [];
    options.tools = delegatedClaudeTools(readOnlyWorkflowRole);
  }
  return { options, mcpNotices };
};

const applyClaudeCodeExecutablePath = (options: Options, executablePath: string): void => {
  options.pathToClaudeCodeExecutable = executablePath;
  // The installed Claude Code can be older than the SDK's bundled one and then cannot read MCP
  // servers or inline settings from the initialize request. Neither holds a host token or secret.
  options.mcpServersDelivery = "argv";
  options.settingsDelivery = "argv";
};

const buildClaudeMcpServers = async ({
  resolvedDependencies,
  serviceInput,
  session,
  rolePolicy,
  workflowDesigner,
}: {
  resolvedDependencies: ClaudeAgentSdkOptionsDependencies;
  serviceInput: CreateClaudeAgentSdkServiceInput;
  session: ClaudeSessionContext;
  rolePolicy: WorkflowRolePolicy | null;
  workflowDesigner: boolean;
}): Promise<Record<string, McpServerConfig>> => {
  const [command, ...args] = resolvedDependencies.mcpCommand;
  if (!command) {
    throw new HostValidationError({
      field: "mcpCommand",
      message: "OpenDucktor MCP command cannot be empty.",
    });
  }
  const baseBridgeEnvironment = buildOpenDucktorMcpBridgeEnvironment(
    resolvedDependencies.mcpBridgeConnection,
    "claude",
  );
  const bridgeEnvironment = rolePolicy
    ? {
        ...baseBridgeEnvironment,
        ODT_ALLOWED_TOOLS: rolePolicy.tools.join(","),
      }
    : baseBridgeEnvironment;
  const { ODT_HOST_TOKEN: hostToken, ...publicBridgeEnvironment } = bridgeEnvironment;
  const hostTokenFile = await createSessionScopedClaudeMcpTokenFile({
    hostToken,
    onBackgroundFailure: serviceInput.onBackgroundFailure,
    externalSessionId: session.externalSessionId,
    signal: session.abortController.signal,
  });
  // New, resumed, and forked sessions all know their ID before the query starts.
  const sessionEnvironment = {
    [OPENDUCKTOR_MCP_RUNTIME_SESSION_ID_ENV]: session.externalSessionId,
    [CLAUDE_OPENDUCKTOR_MCP_TOKEN_FILE_ENV]: hostTokenFile,
  };
  const openducktor = {
    type: "stdio",
    command,
    args,
    env: { ...publicBridgeEnvironment, ...sessionEnvironment },
    alwaysLoad: true,
  } satisfies McpServerConfig;
  if (!workflowDesigner) return { openducktor };
  const { ODT_HOST_TOKEN: _, ...publicWorkflowsEnvironment } =
    toWorkflowsMcpEnvironment(baseBridgeEnvironment);
  return {
    openducktor,
    [ODT_WORKFLOWS_MCP_SERVER_NAME]: {
      ...openducktor,
      env: { ...publicWorkflowsEnvironment, ...sessionEnvironment },
    },
  };
};

const createSessionScopedClaudeMcpTokenFile = async ({
  externalSessionId,
  hostToken,
  onBackgroundFailure,
  signal,
}: {
  externalSessionId: string;
  hostToken: string;
  onBackgroundFailure: CreateClaudeAgentSdkServiceInput["onBackgroundFailure"];
  signal: AbortSignal;
}): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), "openducktor-claude-mcp-"));
  const tokenPath = join(directory, "host-token");
  try {
    await writeFile(tokenPath, hostToken, { encoding: "utf8", mode: 0o600 });

    const cleanup = (): void => {
      void rm(directory, { recursive: true, force: true }).catch((cause) => {
        Effect.runFork(
          onBackgroundFailure(
            new HostOperationError({
              operation: "claudeRuntime.cleanupMcpTokenDirectory",
              message: `Failed to remove Claude MCP token directory for session '${externalSessionId}': ${errorMessage(cause)}`,
              cause,
              details: { directory, externalSessionId },
            }),
          ),
        );
      });
    };
    if (signal.aborted) {
      cleanup();
    } else {
      signal.addEventListener("abort", cleanup, { once: true });
    }
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return tokenPath;
};
