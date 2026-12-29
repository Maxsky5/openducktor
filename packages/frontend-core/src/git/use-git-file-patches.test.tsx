import "../test-support/dom-environment";
import { expect, mock, test } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { ClientConnectionProvider } from "../connection/client-connection-react";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { testWorkspaceCheckout } from "../test-support/runner-fixture";
import { createEmptyScopeState } from "./model/scope-state";
import { type GitFileDiffView, useGitFilePatches } from "./use-git-file-patches";
import { gitQueryKeys } from "../queries/git";

const repo = testWorkspaceCheckout();
const directory = "/worktree";
const base = { file: "app.ts", additions: 6000, deletions: 0, type: "modified" as const, diff: "" };
const source = (hash: string) => ({
  repo,
  worktreePath: directory,
  comparisonReference: "main",
  scopeStatesByScope: {
    uncommitted: createEmptyScopeState(),
    target: {
      ...createEmptyScopeState(),
      fileDiffs: [
        { ...base, deferredPatch: { hash, bytes: 100000 } },
        { ...base, file: "small.ts", diff: "+a" },
      ],
    },
  },
});

test("reads only open deferred patches, retries a failure and refreshes the list on a stale reply", async () => {
  const hash = "a".repeat(64);
  let fail = true;
  const gitGetFilePatch = mock(async () => {
    if (fail) throw new Error("Cannot read app.ts");
    return { hash, diff: "+content", truncated: true };
  });
  const connection = createTestClientConnection({ client: { gitGetFilePatch } });
  const key = gitQueryKeys.worktreeStatus(repo, "main", directory);
  connection.queryClient.setQueryData(key, {});
  const hook = renderHook(
    ({ open, revision }): GitFileDiffView | undefined =>
      useGitFilePatches(source(revision), "target", (_, file) => open || file === "small.ts").target
        .fileDiffs[0],
    {
      initialProps: { open: false, revision: hash },
      wrapper: ({ children }: PropsWithChildren) => (
        <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
      ),
    },
  );
  try {
    expect(gitGetFilePatch).not.toHaveBeenCalled();
    hook.rerender({ open: true, revision: hash });
    await waitFor(() =>
      expect(hook.result.current?.patchRead).toMatchObject({
        kind: "error",
        message: "Cannot read app.ts",
      }),
    );
    const failure = hook.result.current?.patchRead;
    fail = false;
    await act(async () => {
      if (failure?.kind === "error") failure.retry();
    });
    await waitFor(() =>
      expect(hook.result.current).toMatchObject({
        diff: "+content",
        patchRead: { kind: "ready", truncated: true },
      }),
    );
    hook.rerender({ open: true, revision: "b".repeat(64) });
    expect(hook.result.current?.diff).toBe("");
    await waitFor(() =>
      expect(connection.queryClient.getQueryState(key)?.isInvalidated).toBe(true),
    );
    expect(gitGetFilePatch).toHaveBeenCalledTimes(3);
  } finally {
    hook.unmount();
    await connection.dispose();
  }
});
