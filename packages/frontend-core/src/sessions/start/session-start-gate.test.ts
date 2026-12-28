import { describe, expect, test } from "bun:test";
import { createSessionStartGate } from "./session-start-gate";

describe("createSessionStartGate", () => {
  test("does not execute queued starts after clear", async () => {
    const gate = createSessionStartGate<string>();
    const firstStartEntered = Promise.withResolvers<void>();
    const releaseFirstStart = Promise.withResolvers<void>();
    const started: string[] = [];

    const firstStart = gate.run(
      "task-1",
      async () => {
        started.push("first");
        firstStartEntered.resolve();
        await releaseFirstStart.promise;
        return "first";
      },
      "queue",
    );
    await firstStartEntered.promise;
    const secondStart = gate.run(
      "task-1",
      async () => {
        started.push("second");
        return "second";
      },
      "queue",
    );

    gate.clear();
    releaseFirstStart.resolve();

    await expect(firstStart).resolves.toBe("first");
    await expect(secondStart).rejects.toThrow("Session start gate was cleared.");
    expect(started).toEqual(["first"]);
  });

  test("keeps each queued start result after an earlier rejection", async () => {
    const gate = createSessionStartGate<string>();

    const firstStart = gate.run(
      "task-1",
      async () => {
        throw new Error("first failed");
      },
      "queue",
    );
    const secondStart = gate.run("task-1", async () => "second", "queue");

    await expect(firstStart).rejects.toThrow("first failed");
    await expect(secondStart).resolves.toBe("second");
  });
});
