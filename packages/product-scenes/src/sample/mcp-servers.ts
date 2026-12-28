// The MCP servers of Sam in each runtime, as the start dialogs sum them up. The names are fictional.
// The agent-assets scene shows the same servers before the visitor adds one.
import type { RuntimeKind } from "./models";

/** The servers that a new session of a runtime starts with, and the count of all its servers. */
type SessionServers = { enabled: readonly string[]; total: number };

export const SESSION_SERVERS = {
  opencode: { enabled: ["browser", "error-tracker", "package-docs", "translations"], total: 4 },
  codex: { enabled: ["browser", "design-files", "notes-db", "package-docs"], total: 5 },
  claude: {
    enabled: [
      "browser",
      "design-files",
      "error-tracker",
      "notes-db",
      "package-docs",
      "translations",
    ],
    total: 6,
  },
  antigravity: { enabled: ["browser", "package-docs"], total: 2 },
} as const satisfies Record<RuntimeKind, SessionServers>;
