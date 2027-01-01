import { expect, test } from "bun:test";
import { Effect } from "effect";
import { undoOutdatedMerge } from "./merge-target";

test("does not undo a merge when the checkout changes during the fetch", async () => {
  let revision = "applied";
  let resets = 0;

  const undone = await Effect.runPromise(
    undoOutdatedMerge(
      {
        getCurrentBranch: () => Effect.sync(() => ({ name: "main", detached: false, revision })),
        isAncestor: () => Effect.succeed(false),
        resetKeep: () =>
          Effect.sync(() => {
            resets += 1;
          }),
      },
      {
        fetchOnlyRef: () =>
          Effect.sync(() => {
            revision = "user commit";
            return { outcome: "fetched" as const, output: "" };
          }),
      },
      {
        repoPath: "/repo",
        remote: "origin",
        branch: "main",
        previousTargetOid: "previous",
        appliedTargetOid: "applied",
      },
    ),
  );

  expect(undone).toBe(false);
  expect(resets).toBe(0);
});
