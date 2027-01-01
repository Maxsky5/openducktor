import { expect, test } from "bun:test";
import { Effect } from "effect";
import { createGitPortTestDouble } from "../../../test-support/service-test-doubles";
import { undoOutdatedMerge } from "./merge-target";

test("does not undo a merge when the checkout changes during the fetch", async () => {
  let revision = "applied";
  let resets = 0;

  const outcome = await Effect.runPromise(
    undoOutdatedMerge(
      createGitPortTestDouble({
        getCurrentBranch: () => Effect.sync(() => ({ name: "main", detached: false, revision })),
        isAncestor: () => Effect.succeed(false),
        readPublicationTarget: (input) =>
          Effect.succeed({ ...input, sourceOid: "applied", endpoints: [] }),
        inspectPublication: () => Effect.succeed([]),
        resetKeep: () =>
          Effect.sync(() => {
            resets += 1;
          }),
      }),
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

  expect(outcome).toBe("kept");
  expect(resets).toBe(0);
});
