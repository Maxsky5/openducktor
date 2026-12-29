import type { RuntimeExecutableProbesByKind } from "../../ports/runtime-executable-probe-port";
import { createAntigravityExecutableProbe } from "../antigravity/antigravity-executable-probe";
import { createClaudeExecutableProbe } from "../claude/claude-executable-probe";
import { createCodexExecutableProbe } from "../codex/codex-executable-probe";
import { createOpenCodeExecutableProbe } from "../opencode/opencode-executable-probe";

export const createRuntimeExecutableProbes = ({
  clientVersion,
  readEnv,
}: {
  clientVersion: string;
  readEnv: () => NodeJS.ProcessEnv;
}): RuntimeExecutableProbesByKind => ({
  antigravity: createAntigravityExecutableProbe({ readEnv, clientVersion }),
  claude: createClaudeExecutableProbe({ readEnv }),
  codex: createCodexExecutableProbe({ readEnv, clientVersion }),
  opencode: createOpenCodeExecutableProbe({ readEnv }),
});
