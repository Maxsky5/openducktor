import { describe, expect, test } from "bun:test";
import type { UsageIndexProgress } from "@openducktor/contracts";
import {
  addRunnerProgress,
  carryProgress,
  isSummarizing,
  shareOfRunners,
  shownProgress,
} from "./usage-progress";

type Runtime = UsageIndexProgress["runtimes"][number];

const runtime = (
  name: Runtime["runtime"],
  progress: number,
  done: number,
  total: number | null,
): Runtime => ({ runtime: name, progress, done: progress === 1, sessions: { done, total } });

const event = (startedAt: string, runtimes: Runtime[]): UsageIndexProgress => ({
  phase: "reading",
  summarized: 0,
  first: true,
  startedAt,
  runtimes,
});

describe("usage progress across reads", () => {
  test("interleaved runner progress keeps each runtime's current count", () => {
    const forRunner = (runnerId: string, done: number) => ({
      runnerId,
      ...event("2026-11-22T10:00:00Z", [runtime("codex", done / 10, done, 10)]),
    });
    const a = addRunnerProgress(undefined, forRunner("a", 2));
    const b = addRunnerProgress(a.carried, forRunner("b", 4));
    const later = addRunnerProgress(b.carried, forRunner("a", 6));
    expect(later.progress.runtimes).toEqual([runtime("codex", 0.5, 10, 20)]);
  });

  test("a finished runner does not count in the share of a runner that still reads", () => {
    const forRunner = (runnerId: string, progress: number) => ({
      runnerId,
      ...event("2026-11-22T10:00:00Z", [runtime("codex", progress, 1, 10)]),
    });
    const fast = addRunnerProgress(undefined, { ...forRunner("fast", 1), summarized: 1 });
    const { carried } = addRunnerProgress(fast.carried, forRunner("slow", 0.25));
    expect(shareOfRunners(carried, ["fast"])).toBe(1);
    expect(shareOfRunners(carried, ["slow"])).toBe(0.2);
    expect(shareOfRunners(carried, ["unknown"])).toBe(0);
  });

  test("continues from what a canceled read finished when the user picks another range", () => {
    // The first read finished Claude Code and OpenCode, and half of Codex, when the user chose
    // All time. The next read parses only the Codex rollouts that the first read did not start.
    let carried = carryProgress(
      null,
      event("2026-11-22T10:00:00.000Z", [
        runtime("claude", 1, 223, 223),
        runtime("codex", 0.5, 300, 2_752),
        runtime("opencode", 1, 2_599, 2_599),
      ]),
    );
    carried = carryProgress(
      carried,
      event("2026-11-22T10:00:30.000Z", [runtime("codex", 0.25, 100, 2_452)]),
    );
    expect(shownProgress(carried).runtimes).toEqual([
      { runtime: "codex", progress: 0.625, done: false, sessions: { done: 400, total: 2_752 } },
      { runtime: "claude", progress: 1, done: true, sessions: { done: 223, total: 223 } },
      { runtime: "opencode", progress: 1, done: true, sessions: { done: 2_599, total: 2_599 } },
    ]);
  });

  test("keeps a runtime done when a later read adds what changed during the first one", () => {
    let carried = carryProgress(
      null,
      event("2026-11-22T10:00:00.000Z", [runtime("opencode", 1, 2_599, 2_599)]),
    );
    carried = carryProgress(
      carried,
      event("2026-11-22T10:01:00.000Z", [runtime("opencode", 0.5, 0, 0)]),
    );
    expect(shownProgress(carried).runtimes).toEqual([
      { runtime: "opencode", progress: 1, done: true, sessions: { done: 2_599, total: 2_599 } },
    ]);
  });

  test("shows a single read as it is", () => {
    const only = event("2026-11-22T10:00:00.000Z", [runtime("claude", 0.5, 2, 4)]);
    const carried = carryProgress(carryProgress(null, only), only);
    expect(shownProgress(carried)).toEqual(only);
  });
});

describe("isSummarizing", () => {
  test("starts once every runtime is done, also before the phase changes", () => {
    const reading = event("2026-11-22T10:00:00.000Z", [
      runtime("claude", 1, 4, 4),
      runtime("codex", 0.5, 1, 2),
    ]);
    expect(isSummarizing(reading)).toBe(false);
    expect(
      isSummarizing({
        ...reading,
        runtimes: [runtime("claude", 1, 4, 4), runtime("codex", 1, 2, 2)],
      }),
    ).toBe(true);
    expect(isSummarizing({ ...reading, phase: "summarizing" })).toBe(true);
    expect(isSummarizing({ ...reading, phase: "preparing", runtimes: [] })).toBe(false);
  });
});
