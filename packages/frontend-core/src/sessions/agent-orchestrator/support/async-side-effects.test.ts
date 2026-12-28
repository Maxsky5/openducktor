import { describe, expect, test } from "bun:test";
import { runOrchestratorSideEffect } from "./async-side-effects";

describe("agent-orchestrator/support/async-side-effects", () => {
  test("logs side-effect failures as errors by default", async () => {
    const originalError = console.error;
    const calls: unknown[][] = [];
    console.error = (...args: unknown[]) => {
      calls.push(args);
    };

    let observedReason = "";
    try {
      await new Promise<void>((resolve) => {
        runOrchestratorSideEffect("side-effect-default", Promise.reject(new Error("boom")), {
          onFailure: (failure) => {
            observedReason = failure.reason;
            resolve();
          },
        });
      });
    } finally {
      console.error = originalError;
    }

    expect(observedReason).toBe("boom");
    expect(calls.length).toBe(1);
    expect(String(calls[0]?.[1] ?? "")).toBe("side-effect-default");
  });

  test("reports a failure without a log in no-log mode", async () => {
    const originalError = console.error;
    const calls: unknown[][] = [];
    console.error = (...args: unknown[]) => {
      calls.push(args);
    };

    try {
      await new Promise<void>((resolve) => {
        runOrchestratorSideEffect("side-effect-none", Promise.reject(new Error("hidden")), {
          logLevel: "none",
          onFailure: () => resolve(),
        });
      });
    } finally {
      console.error = originalError;
    }

    expect(calls).toHaveLength(0);
  });
});
