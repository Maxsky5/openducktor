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

describe("readTranscriptWait", () => {
  test("waits for nothing when the transcript has rows, also under a load notice", () => {
    expect(
      readTranscriptWait({
        notice: notice("runtime_waiting", "loading"),
        hasRows: true,
        rowsBuilding: false,
        transcriptLoading: false,
        sessionsLoading: false,
      }),
    ).toEqual(NONE);
  });

  test("keeps the first rows waiting while the sessions of their chips load", () => {
    expect(
      readTranscriptWait({
        notice: null,
        hasRows: true,
        rowsBuilding: false,
        transcriptLoading: false,
        sessionsLoading: true,
      }),
    ).toEqual(pending("Loading session"));
  });

  test("names the wait after its load notice", () => {
    expect(
      readTranscriptWait({
        notice: notice("runtime_waiting", "loading", "Runtime is starting"),
        hasRows: false,
        rowsBuilding: false,
        transcriptLoading: false,
        sessionsLoading: false,
      }),
    ).toEqual(pending("Runtime is starting"));
  });

  test("waits for rows that build under a history warning, without a session load", () => {
    expect(
      readTranscriptWait({
        notice: notice("session_history_warning", "error"),
        hasRows: false,
        rowsBuilding: true,
        transcriptLoading: false,
        sessionsLoading: false,
      }),
    ).toEqual(BUILDING);
  });

  test("marks a load notice of a session whose rows build as a build", () => {
    expect(
      readTranscriptWait({
        notice: notice("session_loading", "loading", "Loading session"),
        hasRows: false,
        rowsBuilding: true,
        transcriptLoading: false,
        sessionsLoading: false,
      }),
    ).toEqual(BUILDING);
  });

  test("ends a load with a failure notice, before the load state", () => {
    expect(
      readTranscriptWait({
        notice: notice("runtime_blocked", "error"),
        hasRows: false,
        rowsBuilding: false,
        transcriptLoading: true,
        sessionsLoading: false,
      }),
    ).toEqual({ kind: "failed" });
  });

  test("waits for a load without a notice", () => {
    expect(
      readTranscriptWait({
        notice: null,
        hasRows: false,
        rowsBuilding: false,
        transcriptLoading: true,
        sessionsLoading: false,
      }),
    ).toEqual(pending("Loading session"));
  });

  test("does not wait for a branch name", () => {
    expect(
      readTranscriptWait({
        notice: notice("branch_naming", "loading"),
        hasRows: false,
        rowsBuilding: false,
        transcriptLoading: false,
        sessionsLoading: false,
      }),
    ).toEqual(NONE);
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
