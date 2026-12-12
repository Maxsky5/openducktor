import type { AgentChatTranscriptNotice } from "../send/agent-chat.types";

const LOADING_SESSION_LABEL = "Loading session";

/** The notices that load the transcript itself. Their transcript shows a skeleton. */
const TRANSCRIPT_LOAD_NOTICE_KINDS: ReadonlySet<AgentChatTranscriptNotice["kind"]> = new Set([
  "runtime_waiting",
  "session_loading",
]);

/**
 * What a transcript without rows waits for: nothing, its rows under a label, or nothing more.
 * `sessionLoads` is true while the session itself loads, such as its history over the network,
 * and false while only its rows build from data that the app has.
 */
export type TranscriptWait =
  | { kind: "none" }
  | { kind: "pending"; label: string; sessionLoads: boolean }
  /** The load failed. The transcript shows the failure notice at once. */
  | { kind: "failed" };

const NO_WAIT: TranscriptWait = Object.freeze({ kind: "none" });
const FAILED_WAIT: TranscriptWait = Object.freeze({ kind: "failed" });
const SESSIONS_WAIT: TranscriptWait = Object.freeze({
  kind: "pending",
  label: LOADING_SESSION_LABEL,
  sessionLoads: true,
});

/**
 * The wait of a transcript. A transcript with rows waits only for the sessions that its chips
 * show, from `useTranscriptSessionGate`; its notice, such as a history warning, shows above the
 * rows. Without rows, a load notice names the wait. Rows that
 * build for a loaded session come next, also under a warning. Then an error notice ends the wait
 * as a failure. Last, a load without a notice waits under "Loading session".
 *
 * `hasRows` and `rowsBuilding` are `hasRowsForActiveSession` and `isTranscriptModelMissing` of
 * `useAgentChatTranscriptModel`, so every platform reads the same facts.
 */
export const readTranscriptWait = ({
  notice,
  hasRows,
  rowsBuilding,
  transcriptLoading,
  sessionsLoading,
}: {
  notice: AgentChatTranscriptNotice | null;
  /** True when the transcript has its rows to show, also when the session has no messages. */
  hasRows: boolean;
  /** True when the session is there and its rows build. */
  rowsBuilding: boolean;
  /** True when the transcript state loads, also without a load notice. */
  transcriptLoading: boolean;
  /** True while the first rows wait for the sessions that their chips show. */
  sessionsLoading: boolean;
}): TranscriptWait => {
  if (hasRows) return sessionsLoading ? SESSIONS_WAIT : NO_WAIT;
  if (notice && TRANSCRIPT_LOAD_NOTICE_KINDS.has(notice.kind))
    return { kind: "pending", label: notice.title, sessionLoads: !rowsBuilding };
  if (rowsBuilding) return { kind: "pending", label: LOADING_SESSION_LABEL, sessionLoads: false };
  if (notice?.severity === "error") return FAILED_WAIT;
  if (transcriptLoading)
    return { kind: "pending", label: LOADING_SESSION_LABEL, sessionLoads: true };
  return NO_WAIT;
};

/** The load phase of a transcript: whether its session loads, and when rows last came after it. */
export type LoadPhaseState = {
  loadKey: string | null;
  sessionLoads: boolean;
  /** The time when rows last came after a load of the session, or null before the first one. */
  revealedAt: number | null;
};

const loadsSession = (wait: TranscriptWait): boolean =>
  wait.kind === "pending" && wait.sessionLoads;

export const initialLoadPhase = (loadKey: string | null, wait: TranscriptWait): LoadPhaseState => ({
  loadKey,
  sessionLoads: loadsSession(wait),
  revealedAt: null,
});

/**
 * The next state for the current `wait`, or `state` itself when nothing changes. Rows that come
 * after a load of the session reveal once. Rows that only build from data that the app has, and a
 * failure, show at once. A new `loadKey`, such as another session, starts again and keeps the
 * time of the last reveal.
 */
export const advanceLoadPhase = (
  state: LoadPhaseState,
  { loadKey, wait, now }: { loadKey: string | null; wait: TranscriptWait; now: number },
): LoadPhaseState => {
  if (state.loadKey !== loadKey) {
    return { ...initialLoadPhase(loadKey, wait), revealedAt: state.revealedAt };
  }
  if (loadsSession(wait) && !state.sessionLoads) return { ...state, sessionLoads: true };
  if (wait.kind === "pending" || !state.sessionLoads) return state;
  return {
    ...state,
    sessionLoads: false,
    revealedAt: wait.kind === "none" ? now : state.revealedAt,
  };
};
