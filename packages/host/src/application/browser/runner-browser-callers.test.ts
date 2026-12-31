import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createCallerChainResolver } from "../agent-sessions/caller-chain-resolver";
import { createRunnerBrowserCallers } from "./runner-browser-callers";
import { createBrowserCallerResolver } from "./browser-caller-resolver";

test("only the same live caller keeps browser access across a temporary outage", async () => {
  const ref = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "repo",
    runtimeKind: "codex" as const,
    externalSessionId: "parent",
    workingDirectory: "/repo",
  };
  const snapshot = { ref };
  const child = { ref: { ...ref, externalSessionId: "child" }, parentExternalSessionId: "parent" };
  let snapshots = [snapshot, child];
  const chains = createCallerChainResolver({
    runnerId: TEST_RUNNER_ID,
    liveSessions: {
      list: () => [
        { binding: { runtimeKind: "codex" }, listSnapshots: () => Effect.succeed(snapshots) },
      ],
    },
  });
  const link = { connection: { online: true } };
  let reads = 0;
  let drop = false;
  let deny = false;
  const callers = createRunnerBrowserCallers(
    chains,
    {
      resolve: () =>
        Effect.gen(function* () {
          reads++;
          if (deny) return yield* new HostValidationError({ field: "caller", message: "Denied" });
          if (drop) {
            link.connection.online = false;
            return yield* new HostOperationError({ operation: "owner.read", message: "Link lost" });
          }
          return {
            kind: "task" as const,
            taskId: "one",
            role: "build",
            runtimeKind: "codex" as const,
            runtimeProfileId: "codex",
            externalSessionId: "parent",
          };
        }),
    },
    link,
  );
  const browser = createBrowserCallerResolver(callers);
  const read = (id = "child") =>
    Effect.runPromise(
      browser.resolve({ workspaceId: "repo", caller: { runtime: "codex", runtimeSessionId: id } }),
    );
  const owner = await read();
  drop = true;
  await expect(read()).rejects.toThrow("Link lost");
  drop = false;
  expect(await read()).toEqual(owner);
  expect(reads).toBe(2);
  await expect(read("parent")).rejects.toThrow("verified browser owner");
  snapshots = [snapshot, child, child];
  await expect(read()).rejects.toThrow("unique live session");
  snapshots = [snapshot, child];
  callers.observe({ type: "session_removed", ref });
  await expect(read()).rejects.toThrow("verified browser owner");
  link.connection = { online: true };
  expect(await read()).toEqual(owner);
  expect(reads).toBe(3);
  deny = true;
  await expect(read()).rejects.toThrow("Denied");
  link.connection.online = false;
  await expect(read()).rejects.toThrow("verified browser owner");
  deny = false;
  link.connection = { online: true };
  expect(await read()).toEqual(owner);
  link.connection = { online: false };
  await expect(read()).rejects.toThrow("verified browser owner");
});
