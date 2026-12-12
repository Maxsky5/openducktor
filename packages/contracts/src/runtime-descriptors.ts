import {
  type RuntimeCapabilities,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeSupportedScope,
  runtimeSupportedScopeValues,
} from "./agent-runtime-schemas";
import {
  opencodeOdtToolIdPrefixes,
  toClaudeOdtToolId,
  toOpencodeOdtToolIds,
} from "./odt-mcp-tool-ids";
import { ODT_MCP_SERVER_NAME, ODT_WORKFLOW_AGENT_TOOL_NAMES } from "./odt-tool-names";
import { defaultRuntimeProfileId, type RuntimeProfileSettings } from "./runtime-profile-schemas";

const OPENCODE_READ_ONLY_ROLE_BLOCKED_TOOLS = [
  "edit",
  "write",
  "apply_patch",
  "ast_grep_replace",
  "lsp_rename",
] as const;
const NATIVE_RUNTIME_SUPPORTED_SCOPES: RuntimeSupportedScope[] = [...runtimeSupportedScopeValues];

export const OPENCODE_ODT_TOOL_ID_PREFIXES = opencodeOdtToolIdPrefixes(ODT_MCP_SERVER_NAME);

export const toOpencodeOdtToolAliases = (canonicalOdtToolName: string): string[] =>
  toOpencodeOdtToolIds(ODT_MCP_SERVER_NAME, canonicalOdtToolName);

export const toOpencodeExposedOdtToolIds = (canonicalOdtToolName: string): string[] => [
  canonicalOdtToolName,
  ...toOpencodeOdtToolAliases(canonicalOdtToolName),
];

const createOpencodeWorkflowToolAliasesByCanonical =
  (): RuntimeDescriptor["workflowToolAliasesByCanonical"] => {
    const aliasesByCanonical: RuntimeDescriptor["workflowToolAliasesByCanonical"] = {};

    for (const toolName of ODT_WORKFLOW_AGENT_TOOL_NAMES) {
      aliasesByCanonical[toolName] = toOpencodeOdtToolAliases(toolName);
    }

    return aliasesByCanonical;
  };

export const OPENCODE_RUNTIME_CAPABILITIES = {
  speed: { support: "none" },
  provisioningMode: "host_managed",
  workflow: {
    supportsOdtWorkflowTools: true,
    supportedScopes: NATIVE_RUNTIME_SUPPORTED_SCOPES,
  },
  sessionLifecycle: {
    supportedStartModes: ["fresh", "reuse", "fork"],
    supportsSessionFork: true,
    forkTargets: ["session", "message"],
    supportsListLiveSessions: true,
    supportsPendingInputSnapshots: true,
    supportsInterruptedTurnResume: true,
    supportsUsageLimitAutoResume: false,
  },
  messageDelivery: {
    minimumSteeringRuntimeVersion: "2.0.24",
  },
  goals: {
    minimumRuntimeVersion: "2.2.1",
    supportsPauseResume: true,
  },
  history: {
    loadable: true,
    fidelity: "message",
    replay: "snapshot",
    stableItemIds: true,
    stableItemOrder: true,
    exposesCompletionState: true,
    limitations: [
      "OpenCode owns V1 history conversion. Unavailable attachments and interrupted tools remain visible. V1 session permissions and plugins do not carry their old behavior into V2.",
    ],
  },
  approvals: {
    supportedRequestTypes: ["permission_grant", "runtime_tool"],
    supportedReplyOutcomes: ["approve_once", "approve_always", "reject"],
    omittedPermissionBehavior: "deny",
    pendingVisibility: ["live_snapshot"],
    canClassifyMutatingRequests: true,
    readOnlyAutoRejectSafe: true,
  },
  structuredInput: {
    supportsQuestions: true,
    supportsMultipleQuestions: true,
    supportedAnswerModes: ["free_text", "single_select", "multi_select"],
    supportsRequiredQuestions: true,
    supportsDefaultValues: false,
    supportsSecretInput: false,
    supportsCustomAnswers: true,
    supportsQuestionResolution: true,
    pendingVisibility: ["live_snapshot"],
  },
  promptInput: {
    supportedParts: [
      "text",
      "slash_command",
      "file_reference",
      "folder_reference",
      "skill_mention",
      "subagent_reference",
    ],
    supportsAttachments: true,
    supportsSlashCommands: true,
    supportsFileSearch: true,
    supportsSkillReferences: true,
    supportsSubagentReferences: true,
  },
  optionalSurfaces: {
    supportsTurnGenerationRate: true,
    supportsProfiles: true,
    supportsVariants: true,
    supportsTodos: false,
    supportsDiff: true,
    supportsFileStatus: true,
    supportsMcpStatus: true,
    supportsImageGeneration: false,
    supportsRunningCommandOutput: false,
    supportsSubagents: true,
    supportedSubagentExecutionModes: ["foreground", "background"],
  },
} as const satisfies RuntimeCapabilities;

const CODEX_READ_ONLY_ROLE_BLOCKED_TOOLS = [
  "patch",
  "write",
  "shell",
  "network",
  "permissions",
] as const;

export const CODEX_RUNTIME_CAPABILITIES = {
  speed: { support: "model" },
  provisioningMode: "host_managed",
  workflow: {
    supportsOdtWorkflowTools: true,
    supportedScopes: NATIVE_RUNTIME_SUPPORTED_SCOPES,
  },
  sessionLifecycle: {
    supportedStartModes: ["fresh", "reuse", "fork"],
    supportsSessionFork: true,
    forkTargets: ["session", "message"],
    supportsListLiveSessions: true,
    supportsPendingInputSnapshots: true,
    supportsInterruptedTurnResume: true,
    supportsUsageLimitAutoResume: true,
  },
  messageDelivery: {
    minimumSteeringRuntimeVersion: "0.106.0",
  },
  goals: {
    minimumRuntimeVersion: "0.166.0",
    supportsPauseResume: true,
  },
  history: {
    loadable: true,
    fidelity: "message",
    replay: "snapshot",
    stableItemIds: true,
    stableItemOrder: true,
    exposesCompletionState: false,
    limitations: [
      "Codex history does not record the model or effort of a turn. A reloaded reply names only the runtime.",
    ],
  },
  approvals: {
    supportedRequestTypes: ["command_execution", "file_change", "permission_grant", "runtime_tool"],
    supportedReplyOutcomes: ["approve_once", "approve_session", "approve_always", "reject"],
    omittedPermissionBehavior: "deny",
    pendingVisibility: ["live_snapshot"],
    canClassifyMutatingRequests: true,
    readOnlyAutoRejectSafe: true,
  },
  structuredInput: {
    supportsQuestions: true,
    supportsMultipleQuestions: true,
    supportedAnswerModes: ["free_text", "single_select", "multi_select"],
    supportsRequiredQuestions: true,
    supportsDefaultValues: false,
    supportsSecretInput: false,
    supportsCustomAnswers: true,
    supportsQuestionResolution: true,
    pendingVisibility: ["live_snapshot"],
  },
  promptInput: {
    supportedParts: [
      "text",
      "slash_command",
      "skill_mention",
      "file_reference",
      "folder_reference",
    ],
    supportsAttachments: true,
    supportsSlashCommands: true,
    supportsFileSearch: true,
    supportsSkillReferences: true,
    supportsSubagentReferences: false,
  },
  optionalSurfaces: {
    supportsTurnGenerationRate: false,
    supportsProfiles: false,
    supportsVariants: true,
    supportsTodos: true,
    supportsDiff: true,
    supportsFileStatus: false,
    supportsMcpStatus: true,
    supportsImageGeneration: true,
    supportsRunningCommandOutput: true,
    supportsSubagents: true,
    supportedSubagentExecutionModes: [],
  },
} as const satisfies RuntimeCapabilities;

const CLAUDE_READ_ONLY_ROLE_BLOCKED_TOOLS = [
  "Edit",
  "MultiEdit",
  "NotebookEdit",
  "Write",
  "WebFetch",
  "WebSearch",
] as const;

export const toClaudeOdtToolAliases = (canonicalOdtToolName: string): string[] => [
  toClaudeOdtToolId(ODT_MCP_SERVER_NAME, canonicalOdtToolName),
];

const createClaudeWorkflowToolAliasesByCanonical =
  (): RuntimeDescriptor["workflowToolAliasesByCanonical"] => {
    const aliasesByCanonical: RuntimeDescriptor["workflowToolAliasesByCanonical"] = {};

    for (const toolName of ODT_WORKFLOW_AGENT_TOOL_NAMES) {
      aliasesByCanonical[toolName] = toClaudeOdtToolAliases(toolName);
    }

    return aliasesByCanonical;
  };

export const CLAUDE_RUNTIME_CAPABILITIES = {
  speed: { support: "model" },
  provisioningMode: "host_managed",
  workflow: {
    supportsOdtWorkflowTools: true,
    supportedScopes: NATIVE_RUNTIME_SUPPORTED_SCOPES,
  },
  sessionLifecycle: {
    supportedStartModes: ["fresh", "reuse", "fork"],
    supportsSessionFork: true,
    forkTargets: ["session", "message"],
    supportsListLiveSessions: true,
    supportsPendingInputSnapshots: true,
    supportsInterruptedTurnResume: true,
    supportsUsageLimitAutoResume: true,
  },
  messageDelivery: {
    minimumSteeringRuntimeVersion: "2.1.286",
  },
  goals: {
    minimumRuntimeVersion: "2.1.306",
    supportsPauseResume: false,
  },
  history: {
    loadable: true,
    fidelity: "message",
    replay: "snapshot",
    stableItemIds: true,
    stableItemOrder: true,
    exposesCompletionState: false,
    limitations: [
      "Claude Agent SDK session history is loaded from SDK transcript messages; live reconciliation also honors SDK retraction and supersession metadata.",
    ],
  },
  approvals: {
    supportedRequestTypes: ["command_execution", "file_change", "permission_grant", "runtime_tool"],
    supportedReplyOutcomes: ["approve_once", "reject"],
    omittedPermissionBehavior: "deny",
    pendingVisibility: ["live_snapshot"],
    canClassifyMutatingRequests: true,
    readOnlyAutoRejectSafe: true,
  },
  structuredInput: {
    supportsQuestions: true,
    supportsMultipleQuestions: true,
    supportedAnswerModes: ["free_text", "single_select", "multi_select"],
    supportsRequiredQuestions: true,
    supportsDefaultValues: false,
    supportsSecretInput: false,
    supportsCustomAnswers: true,
    supportsQuestionResolution: true,
    pendingVisibility: ["live_snapshot"],
  },
  promptInput: {
    supportedParts: [
      "text",
      "slash_command",
      "skill_mention",
      "file_reference",
      "folder_reference",
    ],
    supportsAttachments: true,
    supportsSlashCommands: true,
    supportsFileSearch: true,
    supportsSkillReferences: true,
    supportsSubagentReferences: false,
  },
  optionalSurfaces: {
    supportsTurnGenerationRate: false,
    supportsProfiles: false,
    supportsVariants: true,
    supportsTodos: true,
    supportsDiff: false,
    supportsFileStatus: false,
    supportsMcpStatus: true,
    supportsImageGeneration: false,
    supportsRunningCommandOutput: false,
    supportsSubagents: true,
    supportedSubagentExecutionModes: ["foreground", "background"],
  },
} as const satisfies RuntimeCapabilities;

export const ANTIGRAVITY_RUNTIME_CAPABILITIES = {
  speed: { support: "none" },
  provisioningMode: "host_managed",
  workflow: {
    supportsOdtWorkflowTools: true,
    supportedScopes: NATIVE_RUNTIME_SUPPORTED_SCOPES,
  },
  sessionLifecycle: {
    supportedStartModes: ["fresh", "reuse"],
    supportsSessionFork: false,
    forkTargets: [],
    supportsListLiveSessions: true,
    supportsPendingInputSnapshots: true,
    supportsInterruptedTurnResume: false,
    supportsUsageLimitAutoResume: false,
  },
  messageDelivery: {
    minimumSteeringRuntimeVersion: "1.5.14",
  },
  goals: {
    // `/goal` keeps the agent working until it reports the goal complete or cancelled.
    minimumRuntimeVersion: "1.5.14",
    supportsPauseResume: false,
  },
  history: {
    loadable: true,
    fidelity: "message",
    replay: "snapshot",
    stableItemIds: true,
    stableItemOrder: true,
    exposesCompletionState: false,
    limitations: [
      "Antigravity history has no approval decisions. A turn that ran outside OpenDucktor has no times, reply model, or stop notice. A tool that Stop interrupted shows as failed, and a slash command shows as text.",
    ],
  },
  approvals: {
    supportedRequestTypes: ["command_execution", "file_change", "runtime_tool"],
    supportedReplyOutcomes: ["approve_once", "reject"],
    omittedPermissionBehavior: "deny",
    pendingVisibility: ["live_snapshot"],
    canClassifyMutatingRequests: true,
    readOnlyAutoRejectSafe: true,
  },
  structuredInput: {
    supportsQuestions: true,
    supportsMultipleQuestions: true,
    supportedAnswerModes: ["free_text", "single_select", "multi_select"],
    supportsRequiredQuestions: false,
    supportsDefaultValues: false,
    supportsSecretInput: false,
    supportsCustomAnswers: true,
    supportsQuestionResolution: true,
    pendingVisibility: ["live_snapshot"],
  },
  promptInput: {
    supportedParts: [
      "text",
      "slash_command",
      "skill_mention",
      "file_reference",
      "folder_reference",
    ],
    supportsAttachments: true,
    supportsSlashCommands: true,
    supportsFileSearch: true,
    supportsSkillReferences: true,
    supportsSubagentReferences: false,
  },
  optionalSurfaces: {
    supportsTurnGenerationRate: false,
    supportsProfiles: false,
    supportsVariants: true,
    supportsTodos: false,
    supportsDiff: false,
    supportsFileStatus: false,
    supportsMcpStatus: false,
    supportsImageGeneration: false,
    supportsRunningCommandOutput: false,
    supportsSubagents: false,
    supportedSubagentExecutionModes: [],
  },
} as const satisfies RuntimeCapabilities;

export const OPENCODE_RUNTIME_DESCRIPTOR = {
  kind: "opencode",
  label: "OpenCode",
  description: "Local OpenCode runtime connected through the OpenDucktor MCP bridge.",
  readOnlyRoleBlockedTools: [...OPENCODE_READ_ONLY_ROLE_BLOCKED_TOOLS],
  workflowToolAliasesByCanonical: createOpencodeWorkflowToolAliasesByCanonical(),
  capabilities: OPENCODE_RUNTIME_CAPABILITIES,
  updateAction: "Run `opencode upgrade`.",
  enableOnDiscovery: true,
  capabilityLimits: [
    {
      scope: "runtime",
      surface: "todos",
      reason:
        "OpenCode V2 has no public todo-state API. Historical tool content remains available.",
    },
  ],
} as const satisfies RuntimeDescriptor;

export const CODEX_RUNTIME_DESCRIPTOR = {
  capabilityLimits: [],
  kind: "codex",
  label: "Codex",
  description: "Local Codex app-server runtime connected through the OpenDucktor MCP bridge.",
  readOnlyRoleBlockedTools: [...CODEX_READ_ONLY_ROLE_BLOCKED_TOOLS],
  workflowToolAliasesByCanonical: {},
  capabilities: CODEX_RUNTIME_CAPABILITIES,
  updateAction:
    "Update Codex with the tool that installed it, for example `npm install -g @openai/codex@latest`.",
  enableOnDiscovery: true,
} as const satisfies RuntimeDescriptor;

export const CLAUDE_RUNTIME_DESCRIPTOR = {
  capabilityLimits: [],
  kind: "claude",
  label: "Claude",
  description: "Local Claude Agent SDK runtime connected through the OpenDucktor MCP bridge.",
  readOnlyRoleBlockedTools: [...CLAUDE_READ_ONLY_ROLE_BLOCKED_TOOLS],
  workflowToolAliasesByCanonical: createClaudeWorkflowToolAliasesByCanonical(),
  capabilities: CLAUDE_RUNTIME_CAPABILITIES,
  updateAction: "Run `claude update`.",
  enableOnDiscovery: true,
} as const satisfies RuntimeDescriptor;

export const ANTIGRAVITY_RUNTIME_DESCRIPTOR = {
  kind: "antigravity",
  label: "Antigravity",
  description: "Local Google Antigravity CLI runtime connected through the OpenDucktor MCP bridge.",
  // The adapter refuses native file changes for read-only roles. Shell commands follow the
  // native Antigravity permissions.
  readOnlyRoleBlockedTools: [],
  workflowToolAliasesByCanonical: {},
  capabilities: ANTIGRAVITY_RUNTIME_CAPABILITIES,
  updateAction: "Run `agy update`.",
  // A discovery fills the executable path, but only the user turns Antigravity on.
  enableOnDiscovery: false,
  capabilityLimits: [
    {
      scope: "runtime",
      surface: "subagents",
      reason:
        "Antigravity reports a subagent as a tool call, with no child session or final state.",
    },
    {
      scope: "runtime",
      surface: "todos",
      reason: "Antigravity sends no ACP plan updates.",
    },
  ],
} as const satisfies RuntimeDescriptor;

export const RUNTIME_DESCRIPTORS_BY_KIND = {
  [OPENCODE_RUNTIME_DESCRIPTOR.kind]: OPENCODE_RUNTIME_DESCRIPTOR,
  [CODEX_RUNTIME_DESCRIPTOR.kind]: CODEX_RUNTIME_DESCRIPTOR,
  [CLAUDE_RUNTIME_DESCRIPTOR.kind]: CLAUDE_RUNTIME_DESCRIPTOR,
  [ANTIGRAVITY_RUNTIME_DESCRIPTOR.kind]: ANTIGRAVITY_RUNTIME_DESCRIPTOR,
} as const satisfies Record<RuntimeKind, RuntimeDescriptor>;

/** Builds the default runtime profile entry for one harness from its legacy runtime setting. */
export const defaultRuntimeProfileFromSetting = (
  kind: RuntimeKind,
  setting: { readonly enabled: boolean; readonly executablePath: string },
  label: string = RUNTIME_DESCRIPTORS_BY_KIND[kind].label,
): RuntimeProfileSettings => ({
  id: defaultRuntimeProfileId(kind),
  runtimeKind: kind,
  name: label,
  enabled: setting.enabled,
  executablePath: setting.executablePath,
  loginFolder: null,
  arguments: [],
  environment: [],
});

/** ACP negotiates forks per connection. Never infer support from a different profile. */
export const runtimeDescriptorForProfile = (
  descriptor: RuntimeDescriptor,
  status: import("./host-runtime-schemas").HostRuntimeStatus | null | undefined,
): RuntimeDescriptor => {
  if (
    descriptor.kind !== "antigravity" ||
    status?.kind !== descriptor.kind ||
    status.state !== "ready" ||
    status.antigravitySessionFork !== true
  )
    return descriptor;
  return {
    ...descriptor,
    capabilities: {
      ...descriptor.capabilities,
      sessionLifecycle: {
        ...descriptor.capabilities.sessionLifecycle,
        supportedStartModes: ["fresh", "reuse", "fork"],
        supportsSessionFork: true,
        forkTargets: ["session", "message"],
      },
    },
  };
};
