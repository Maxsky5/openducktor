// The trigger hints of the composer placeholder. A scene changes them with the runtime of a session.
import type { RuntimeKind } from "../../sample/models";

/**
 * The runtimes whose composer references subagents with @: supportsSubagentReferences of the
 * prompt input capabilities in runtime-descriptors.ts. Each runtime also searches files and offers
 * commands and skills.
 */
const SUBAGENT_REFERENCES = {
  opencode: true,
  codex: false,
  claude: false,
  antigravity: false,
} as const satisfies Record<RuntimeKind, boolean>;

/** The trigger hints of the placeholder on `runtime`, as agent-chat-composer-policy.ts writes them. */
export function composerHints(runtime: RuntimeKind): string {
  const reference = SUBAGENT_REFERENCES[runtime]
    ? "@ for files, subagents, sessions and models"
    : "@ for files, sessions and models";
  return `${reference}; / for commands; $ for skills; # for PRs`;
}
