import "../../test-support/dom-environment";
import { expect, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import type { TranscriptWait } from "./transcript-load-phase";
import { useTranscriptLoadPhase } from "./use-transcript-load-phase";

type Props = { loadKey: string | null; wait: TranscriptWait };

const LOADING: TranscriptWait = { kind: "pending", label: "Loading session", sessionLoads: true };
const NONE: TranscriptWait = { kind: "none" };

const renderPhase = (initialProps: Props) =>
  renderHook((props: Props) => useTranscriptLoadPhase(props), { initialProps });

test("shows rows that the transcript has at once, without a reveal", () => {
  const { result } = renderPhase({ loadKey: "a", wait: NONE });

  expect(result.current).toEqual({ view: { kind: "content" }, revealedAt: null });
});

test("shows the skeleton from the first frame, then reveals the rows the moment they come", () => {
  const { result, rerender } = renderPhase({ loadKey: "a", wait: LOADING });
  expect(result.current.view).toEqual({ kind: "skeleton", label: "Loading session" });

  const before = Date.now();
  rerender({ loadKey: "a", wait: NONE });

  expect(result.current.view).toEqual({ kind: "content" });
  expect(result.current.revealedAt).toBeGreaterThanOrEqual(before);
});

test("shows a failure at once, without a reveal", () => {
  const { result, rerender } = renderPhase({ loadKey: "a", wait: LOADING });

  rerender({ loadKey: "a", wait: { kind: "failed" } });

  expect(result.current).toEqual({ view: { kind: "content" }, revealedAt: null });
});

test("keeps the same skeleton view while the label stays", () => {
  const { result, rerender } = renderPhase({ loadKey: "a", wait: LOADING });
  const first = result.current.view;

  rerender({
    loadKey: "a",
    wait: { kind: "pending", label: "Loading session", sessionLoads: true },
  });

  expect(result.current.view).toBe(first);
});
