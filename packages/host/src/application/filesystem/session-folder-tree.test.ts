import { expect, test } from "bun:test";
import type { WorkspaceFileTreeRefreshInput } from "@openducktor/contracts";
import { Effect } from "effect";
import type { SessionFolderEntry } from "../../ports/session-folders-port";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createSessionFolderTree } from "./session-folder-tree";

const rootPath = "/data/session-folders/one";
const base = { runnerId: TEST_RUNNER_ID, rootPath, refreshId: "refresh" };

test("gives a snapshot without Git data, then a patch for each client revision", async () => {
  let listed: SessionFolderEntry[] = [
    { path: "b.txt", kind: "file" },
    { path: "app", kind: "directory" },
  ];
  const tree = createSessionFolderTree({ listEntries: () => Effect.succeed(listed) });
  const refresh = (input: WorkspaceFileTreeRefreshInput) => Effect.runPromise(tree(input));

  const first = await refresh({ ...base, mode: "full" });
  if (first.kind !== "snapshot") throw new Error("Expected a snapshot");
  expect(first.entries.map(({ path, gitStatus }) => [path, gitStatus])).toEqual([
    ["app", null],
    ["b.txt", null],
  ]);
  expect(first.context).toMatchObject({ gitDirectory: null, branch: null });

  expect(await refresh({ ...base, mode: "incremental", base: first.cursor })).toMatchObject({
    kind: "unchanged",
  });

  listed = [
    { path: "app", kind: "directory" },
    { path: "app/new.ts", kind: "file" },
  ];
  const patch = await refresh({ ...base, mode: "incremental", base: first.cursor });
  expect(patch).toMatchObject({
    kind: "patch",
    upserts: [{ path: "app/new.ts" }],
    removals: ["b.txt"],
  });
  // Another client still has the first revision, and its snapshot does not reset this one.
  const second = await refresh({ ...base, mode: "full" });
  if (second.kind !== "snapshot" || patch.kind !== "patch") throw new Error("Unexpected refresh");
  expect(second.cursor).toEqual(patch.cursor);
  expect(await refresh({ ...base, mode: "incremental", base: first.cursor })).toMatchObject({
    kind: "patch",
    removals: ["b.txt"],
  });
  expect(
    await refresh({ ...base, mode: "incremental", base: { viewId: "other", revision: 0 } }),
  ).toEqual({ kind: "reset_required", reason: "missing_view" });
});
