import type { CodexAppServerThread } from "@openducktor/contracts";

/** A native Codex thread that is idle in the folder `/repo`. */
export const codexThreadFixture = ({
  id,
  ...overrides
}: Pick<CodexAppServerThread, "id"> & Partial<CodexAppServerThread>): CodexAppServerThread => ({
  id,
  extra: null,
  sessionId: id,
  forkedFromId: null,
  parentThreadId: null,
  preview: "",
  ephemeral: false,
  section: null,
  sectionEnteredAt: null,
  projectId: null,
  historyMode: "paginated",
  modelProvider: "openai",
  model: null,
  reasoningEffort: null,
  createdAt: 1_778_112_000,
  updatedAt: 1_778_112_000,
  recencyAt: 1_778_112_000,
  status: { type: "idle" },
  path: null,
  cwd: "/repo",
  cliVersion: "0.156.0-test",
  source: "appServer",
  canAcceptDirectInput: true,
  threadSource: null,
  agentNickname: null,
  agentRole: null,
  gitInfo: null,
  name: null,
  turns: [],
  ...overrides,
});
