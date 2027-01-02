import { createSessionFoldersTestDouble } from "../../test-support/session-folders";
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import { createGitPortTestDouble } from "../../test-support/service-test-doubles";
import { validateWorkspaceSessionTarget } from "./workspace-session-target-check";

test("rejects a saved worktree target that resolves to the repository root", async () => {
  const git = createGitPortTestDouble({
    canonicalizePath: (path) => Effect.succeed(path),
    readCheckout: (path) => Effect.succeed({ root: path, commonDirectory: "/repo/.git" }),
  });

  const error = await Effect.runPromise(
    Effect.flip(
      validateWorkspaceSessionTarget(
        { git, sessionFolders: createSessionFoldersTestDouble() },
        "/repo",
        {
          kind: "local_worktree",
          workingDirectory: "/repo",
          branchName: "feature",
          worktreeState: "present",
        },
      ),
    ),
  );

  expect(error).toBeInstanceOf(HostValidationError);
  expect(error.message).toBe(
    "The worktree of this session is now the repository checkout: /repo. Archive this session, or start a Current checkout session.",
  );
});

test("refuses a worktree of a repository in the session folders", async () => {
  const sessionFolders = createSessionFoldersTestDouble({
    findInside: ({ directories }) => Effect.succeed(directories),
  });
  await expect(
    Effect.runPromise(
      validateWorkspaceSessionTarget(
        { git: createGitPortTestDouble({}), sessionFolders },
        "/repo",
        {
          kind: "local_worktree",
          workingDirectory: "/data/session-folders/one",
          branchName: "feature",
          worktreeState: "present",
        },
      ),
    ),
  ).rejects.toThrow("in the session folders of OpenDucktor: /data/session-folders/one");
});
