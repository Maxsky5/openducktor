import { expect, test } from "bun:test";
import { Effect } from "effect";
import { HostOperationError } from "../../../effect/host-errors";
import { validateTaskSessionDirectory } from "./task-session-directory";

const unreadableRoot = new HostOperationError({
  operation: "filesystem.canonicalize",
  message: "The worktree folder is not a directory.",
});

const validate = (workingDirectory: string) =>
  Effect.runPromise(
    validateTaskSessionDirectory(
      {
        checkouts: {
          read: () =>
            Effect.succeed({ workspaceId: "repo", repoPath: "/repo", worktreeBasePath: null }),
        },
        filesystem: {
          canonicalize: (path) =>
            path === "/file/worktrees" ? Effect.fail(unreadableRoot) : Effect.succeed(path),
        },
        worktreeBases: { managedRoots: () => ["/file/worktrees", "/legacy"] },
      },
      { workspaceId: "repo", workingDirectory },
    ),
  );

test("accepts a session in a readable worktree root when another root cannot be read", async () => {
  await expect(validate("/legacy/task")).resolves.toBeUndefined();
});

test("gives the read error of a root when no other root holds the session", async () => {
  await expect(validate("/elsewhere/task")).rejects.toThrow("is not a directory");
});
