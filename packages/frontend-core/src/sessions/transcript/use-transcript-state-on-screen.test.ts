import "../../test-support/dom-environment";
import { expect, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import type { AgentSessionTranscriptState } from "../agent-orchestrator/transcript/session-transcript-state";
import { useTranscriptStateOnScreen } from "./use-transcript-state-on-screen";

const VISIBLE: AgentSessionTranscriptState = { kind: "visible" };
const REFRESH: AgentSessionTranscriptState = { kind: "session_loading", reason: "refresh" };
const HISTORY: AgentSessionTranscriptState = { kind: "session_loading", reason: "history" };
const FAILED: AgentSessionTranscriptState = { kind: "failed", message: "History unavailable" };
const WAITING: AgentSessionTranscriptState = { kind: "runtime_waiting" };

test.each([
  [
    "a transcript on screen",
    [
      ["a", VISIBLE],
      ["a", REFRESH],
      ["a", REFRESH],
    ],
    "visible",
  ],
  [
    "a transcript on screen while its runtime restarts",
    [
      ["a", WAITING],
      ["a", REFRESH],
    ],
    "visible",
  ],
  [
    "a stale transcript that opens",
    [
      ["a", REFRESH],
      ["a", REFRESH],
    ],
    "session_loading",
  ],
  [
    "another session",
    [
      ["a", VISIBLE],
      ["b", REFRESH],
    ],
    "session_loading",
  ],
  [
    "a return from another session",
    [
      ["a", VISIBLE],
      ["b", VISIBLE],
      ["a", REFRESH],
    ],
    "session_loading",
  ],
  [
    "a transcript without a history",
    [
      ["a", VISIBLE],
      ["a", HISTORY],
    ],
    "session_loading",
  ],
  [
    "a transcript that failed",
    [
      ["a", VISIBLE],
      ["a", FAILED],
      ["a", REFRESH],
    ],
    "session_loading",
  ],
] satisfies [
  string,
  [string, AgentSessionTranscriptState][],
  AgentSessionTranscriptState["kind"],
][])("a refresh of %s", (_name, steps, expected) => {
  const [first, ...later] = steps;
  if (!first) throw new Error("Expected a first state");
  const { result, rerender, unmount } = renderHook(
    ([key, state]: [string, AgentSessionTranscriptState]) => useTranscriptStateOnScreen(key, state),
    { initialProps: first },
  );
  for (const step of later) rerender(step);
  expect(result.current.kind).toBe(expected);
  unmount();
});
