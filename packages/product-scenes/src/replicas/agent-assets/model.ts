// The data and the words of the Agent assets page of packages/frontend/src/pages/agent-assets:
// the MCP servers, the skills, and the subagents of every runtime in one table. The cell of a
// runtime shows the switch of its copy, the connection state of an MCP server, a plus button that
// adds a copy, or a dash when the runtime cannot have one.
import type { RuntimeKind } from "../../sample/models";

/** The columns of the table, in the order of AGENT_ASSET_RUNTIME_KINDS. */
export const ASSET_RUNTIMES = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
] as const satisfies readonly RuntimeKind[];

/** The tabs of the page, in their order. */
export const ASSET_KINDS = ["mcp_server", "skill", "subagent"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/** KIND_LABELS of agent-asset-labels.ts. */
export const ASSET_KIND_LABELS = {
  mcp_server: { many: "MCP servers", noun: "MCP server", nouns: "MCP servers" },
  skill: { many: "Skills", noun: "skill", nouns: "skills" },
  subagent: { many: "Subagents", noun: "subagent", nouns: "subagents" },
} as const satisfies Record<AssetKind, { many: string; noun: string; nouns: string }>;

/** The words of the page and its table. */
export const ASSETS_TEXT = {
  title: "Agent assets",
  description: "Changes apply to new agent sessions.",
  name: "Name",
  connected: "Connected",
  signIn: "Sign in",
  repository: "Repository",
  onlyYou: "Only you",
} as const;

/** The line under the title: agent-assets-page.tsx writes it with the name of the workspace. */
export const assetsDescription = (workspace: string): string =>
  `Skills, subagents, and MCP servers of each runtime, at user level and in ${workspace}. ${ASSETS_TEXT.description}`;

/** The connection of an MCP server that is on. Antigravity reports none. */
export type AssetConnection = "connected" | "sign-in";

/**
 * The cell of one runtime. A locked switch belongs to an asset that the runtime has no setting to
 * turn off. A later connection waits hidden for a scene.
 */
export type AssetCell =
  | { state: "add" | "none" }
  | { state: "on" | "off" | "locked"; connection?: AssetConnection };

export type AssetRowData = {
  name: string;
  description?: string;
  /** The chips after the name: an asset of the repository, and a skill that only you trigger. */
  chips?: readonly ("repository" | "onlyYou")[];
  cells: { [Kind in (typeof ASSET_RUNTIMES)[number]]: AssetCell };
};

/** The words of the New MCP server dialog. */
export const ASSET_FORM_TEXT = {
  title: "New MCP server",
  description:
    "OpenDucktor writes the MCP server in the native format of each runtime that you pick.",
  general: "General",
  runtimeOptions: "Runtime options",
  level: "Level",
  user: "User",
  userHint: "Every workspace",
  repository: "Repository",
  runtimes: "Runtimes",
  name: "Name",
  namePlaceholder: "docs-search",
  transport: "Transport",
  stdio: "Local command",
  stdioHint: "Runs a program on this machine",
  remote: "Remote URL",
  remoteHint: "Connects to an HTTP server",
  command: "Command",
  commandPlaceholder: "npx",
  arguments: "Arguments",
  addArgument: "Add argument",
  url: "URL",
  urlPlaceholder: "https://example.com/mcp",
  headers: "Headers",
  addHeader: "Add header",
  cancel: "Cancel",
  submit: "Create MCP server",
} as const;

/** The toast after a save: use-agent-asset-form.ts, with AFTER_CHANGE_NOTICE. */
export const createdTitle = (name: string): string => `Created ${name}`;
export const AFTER_CHANGE_NOTICE =
  "New agent sessions use it. Running sessions can keep the old version.";
