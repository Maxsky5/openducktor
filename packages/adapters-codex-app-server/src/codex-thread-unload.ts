import { compareRuntimeVersion } from "@openducktor/core";
import { codexSessionRuntimeActivity, codexSubAgentSource } from "./codex-app-server-threads";
import type { CodexSessionState, CodexThreadHistoryReadResponse } from "./types";

/**
 * From this version, Codex unloads a thread without a subscriber only after the thread was idle for
 * a while. An earlier version stops the thread at once, also during a turn.
 */
const CODEX_IDLE_THREAD_UNLOAD_MINIMUM_VERSION = "0.121.0";

/**
 * Tells if the complete history proves that the thread had a turn, never had a subagent, and is no
 * subagent. A fork keeps the subagent items of its source.
 */
export const codexHistoryAllowsUnload = ({ thread }: CodexThreadHistoryReadResponse): boolean =>
  thread.turns.length > 0 &&
  !thread.parentThreadId &&
  !codexSubAgentSource(thread.source) &&
  !thread.turns.some(({ items }) =>
    items.some(({ type }) => type === "collabAgentToolCall" || type === "subAgentActivity"),
  );

/**
 * Tells if Codex can unload the thread of a released session with no loss for a later reopen. An
 * unload loses the subagents, the background commands, and a thread that never ended a turn.
 */
export const canUnloadCodexThread = (
  session: CodexSessionState,
  runtimeVersion: string | null,
): boolean =>
  session.withoutSubagents === true &&
  !session.firstTurnHistory &&
  codexSessionRuntimeActivity(session) === "idle" &&
  compareRuntimeVersion(runtimeVersion, CODEX_IDLE_THREAD_UNLOAD_MINIMUM_VERSION)?.supported ===
    true;
