import { describe, expect, test } from "bun:test";
import type { AgentChatTranscriptNotice } from "../send/agent-chat.types";
import {
  advanceLoadPhase,
  initialLoadPhase,
  readTranscriptWait,
  type TranscriptWait,
} from "./transcript-load-phase";

const notice = (
  kind: AgentChatTranscriptNotice["kind"],
  severity: AgentChatTranscriptNotice["severity"],
  title: string = kind,
): AgentChatTranscriptNotice => ({ kind, severity, title, description: "" });

const pending = (label: string, sessionLoads = true): TranscriptWait => ({
  kind: "pending",
  label,
  sessionLoads,
});
const LOADING = pending("Loading session");
const BUILDING = pending("Loading session", false);
const NONE: TranscriptWait = { kind: "none" };

const IDLE: Parameters<typeof readTranscriptWait>[0] = {
  notice: null,
  hasRows: false,
  rowsBuilding: false,
  transcriptLoading: false,
  sessionsLoading: false,
};

describe("readTranscriptWait", () => {
  test.each<[string, Partial<typeof IDLE>, TranscriptWait]>([
    [
      "waits for nothing when the transcript has rows, also under a load notice",
      { notice: notice("runtime_waiting", "loading"), hasRows: true },
      NONE,
    ],
    [
      "keeps the first rows waiting while the sessions of their chips load",
      { hasRows: true, sessionsLoading: true },
      pending("Loading session"),
    ],
    [
      "names the wait after its load notice",
      { notice: notice("runtime_waiting", "loading", "Runtime is starting") },
      pending("Runtime is starting"),
    ],
    [
      "waits for rows that build under a history warning, without a session load",
      { notice: notice("session_history_warning", "error"), rowsBuilding: true },
      BUILDING,
    ],
    [
      "marks a load notice of a session whose rows build as a build",
      { notice: notice("session_loading", "loading", "Loading session"), rowsBuilding: true },
      BUILDING,
    ],
    [
      "ends a load with a failure notice, before the load state",
      { notice: notice("runtime_blocked", "error"), transcriptLoading: true },
      { kind: "failed" },
    ],
    ["waits for a load without a notice", { transcriptLoading: true }, pending("Loading session")],
    ["does not wait for a branch name", { notice: notice("branch_naming", "loading") }, NONE],
  ])("%s", (_title, input, expected) => {
    expect(readTranscriptWait({ ...IDLE, ...input })).toEqual(expected);
  });
});

describe("advanceLoadPhase", () => {
  test("shows rows at once when the first render has them", () => {
    const state = initialLoadPhase("a", NONE);

    expect(advanceLoadPhase(state, { loadKey: "a", wait: NONE, now: 100 })).toBe(state);
    expect(state).toEqual({ loadKey: "a", sessionLoads: false, revealedAt: null });
  });

  test("reveals the rows that come after a load of the session, also after their build", () => {
    const loading = initialLoadPhase("a", LOADING);
    expect(advanceLoadPhase(loading, { loadKey: "a", wait: LOADING, now: 50 })).toBe(loading);

    const building = advanceLoadPhase(loading, { loadKey: "a", wait: BUILDING, now: 80 });
    expect(advanceLoadPhase(building, { loadKey: "a", wait: NONE, now: 100 })).toEqual({
      loadKey: "a",
      sessionLoads: false,
      revealedAt: 100,
    });
  });

  test("shows rows that only build from data that the app has without a reveal", () => {
    const building = initialLoadPhase("a", BUILDING);

    expect(advanceLoadPhase(building, { loadKey: "a", wait: NONE, now: 100 })).toBe(building);
    expect(building.revealedAt).toBeNull();
  });

  test("ends a failed load without a reveal", () => {
    const loading = initialLoadPhase("a", LOADING);

    expect(advanceLoadPhase(loading, { loadKey: "a", wait: { kind: "failed" }, now: 100 })).toEqual(
      { loadKey: "a", sessionLoads: false, revealedAt: null },
    );
  });

  test("starts again for another session, and keeps the time of the last reveal", () => {
    const revealed = advanceLoadPhase(initialLoadPhase("a", LOADING), {
      loadKey: "a",
      wait: NONE,
      now: 50,
    });

    expect(advanceLoadPhase(revealed, { loadKey: "b", wait: LOADING, now: 60 })).toEqual({
      loadKey: "b",
      sessionLoads: true,
      revealedAt: 50,
    });
  });
});
