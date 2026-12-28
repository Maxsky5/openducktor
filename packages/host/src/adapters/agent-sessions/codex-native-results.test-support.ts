import type { CodexAppServerThread } from "@openducktor/contracts";

const model = {
  id: "gpt-5",
  additionalSpeedTiers: [],
  availabilityNux: null,
  model: "gpt-5",
  displayName: "GPT-5",
  description: "GPT-5 model",
  hidden: false,
  supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "Balanced reasoning" }],
  defaultReasoningEffort: "medium",
  defaultServiceTier: null,
  inputModalities: ["text"],
  modelSpecialty: null,
  multiAgentVersion: null,
  serviceTiers: [],
  supportsPersonality: true,
  isDefault: true,
  upgrade: null,
  upgradeInfo: null,
};

/** The answers of a Codex app-server that serves one model, by request method. */
export const codexNativeResults = {
  initialize: {
    codexHome: "/tmp/codex-home",
    platformFamily: "unix",
    platformOs: "macos",
    userAgent: "codex_cli_rs/0.156.0-test",
  },
  "model/list": { data: [model], nextCursor: null },
};

/** The `thread/start` answer for a thread in `/repo`. */
export const codexThreadStartResult = (thread: CodexAppServerThread) => ({
  approvalPolicy: "on-request",
  approvalsReviewer: "user",
  activePermissionProfile: null,
  cwd: "/repo",
  instructionSources: [],
  model: "gpt-5",
  modelProvider: "openai",
  multiAgentMode: "explicitRequestOnly",
  reasoningEffort: "medium",
  runtimeWorkspaceRoots: ["/repo"],
  sandbox: {
    type: "workspaceWrite",
    excludeSlashTmp: false,
    excludeTmpdirEnvVar: false,
    networkAccess: false,
    writableRoots: ["/repo"],
  },
  serviceTier: null,
  thread,
});
