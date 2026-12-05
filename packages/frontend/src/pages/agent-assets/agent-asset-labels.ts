import {
  AGENT_ASSET_RUNTIME_KINDS,
  type AgentAssetDefinition,
  type AgentAssetKind,
  type AgentAssetLevel,
  type AgentAssetSource,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeKind,
} from "@openducktor/contracts";

export const runtimeLabel = (runtimeKind: RuntimeKind): string =>
  RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label;

const LIST_FORMAT = new Intl.ListFormat("en", { type: "conjunction" });

export const runtimeList = (runtimeKinds: readonly RuntimeKind[]): string =>
  LIST_FORMAT.format(
    AGENT_ASSET_RUNTIME_KINDS.filter((runtimeKind) => runtimeKinds.includes(runtimeKind)).map(
      runtimeLabel,
    ),
  );

export const LEVEL_LABELS = {
  user: "User",
  repository: "Repository",
} satisfies Record<AgentAssetLevel, string>;

export const SOURCE_LABELS = {
  user: "User",
  repository: "Repository",
  local: "Local",
  plugin: "Plugin",
  bundled: "Built in",
  managed: "Managed",
  other: "Other",
  cloud_connector: "Cloud",
} satisfies Record<AgentAssetSource, string>;

export const placeLabel = (definition: AgentAssetDefinition): string =>
  definition.level ? LEVEL_LABELS[definition.level] : SOURCE_LABELS[definition.source];

export const KIND_LABELS = {
  mcp_server: { one: "MCP server", many: "MCP servers", noun: "MCP server", nouns: "MCP servers" },
  skill: { one: "Skill", many: "Skills", noun: "skill", nouns: "skills" },
  subagent: { one: "Subagent", many: "Subagents", noun: "subagent", nouns: "subagents" },
} satisfies Record<AgentAssetKind, { one: string; many: string; noun: string; nouns: string }>;

export const displayPath = (text: string, repoPath: string | null = null): string =>
  (repoPath ? text.replaceAll(`${repoPath}/`, "") : text).replace(
    /(?:\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Za-z]:\\Users\\[^\\\s]+)(?=[/\\]|\s|$)/gu,
    "~",
  );

export const WORKTREE_RULE =
  "Saved in the main checkout and not committed. Task worktrees get it once you commit it or add it to the copy paths of the repository.";

export const TRACKED_FILE_NOTICE = "Git tracks this repository file.";

export const AFTER_CHANGE_NOTICE =
  "New agent sessions use it. Running sessions can keep the old version.";

export const AFTER_DELETE_NOTICE =
  "New agent sessions no longer have it. Running sessions can keep the old version.";
