import { describe, expect, test } from "bun:test";
import {
  parseCodexAppServerRequestResult,
  type CodexAppServerThreadStatus,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { createCodexDirectoryMatcher } from "./codex-directory-identity";
import { probeCodexSessionStatus } from "./codex-session-status-probe";
import { codexThreadFixture } from "../../test-support/codex-thread-fixture";

const directoriesMatch = createCodexDirectoryMatcher({
  canonicalize: (path) => Effect.succeed(path),
});

const deletedDirectoryMatch = createCodexDirectoryMatcher({
  canonicalize: (path) =>
    Effect.fail(
      new HostOperationError({
        operation: "filesystem.canonicalize",
        message: `ENOENT: no such file or directory, realpath '${path}'`,
      }),
    ),
});

const probeThreadStatus = (input: {
  status: CodexAppServerThreadStatus;
  cwd?: string;
  directoriesMatch?: typeof directoriesMatch;
}) =>
  Effect.runPromise(
    probeCodexSessionStatus({
      directoriesMatch: input.directoriesMatch ?? directoriesMatch,
      codexAppServer: {
        request() {
          return Effect.succeed(
            parseCodexAppServerRequestResult("thread/read", {
              thread: codexThreadFixture({
                id: "thread-1",
                status: input.status,
                cwd: input.cwd ?? "/repo/worktree",
              }),
            }),
          );
        },
      },
      runtimeId: "runtime-1",
      externalSessionId: "thread-1",
      workingDirectory: "/repo/worktree",
    }),
  );

describe("probeCodexSessionStatus", () => {
  test("reports active Codex threads as live", async () => {
    await expect(
      probeThreadStatus({ status: { type: "active", activeFlags: [] } }),
    ).resolves.toEqual({
      supported: true,
      hasLiveSession: true,
    });
  });

  test("reports an active Codex thread of another worktree as inactive", async () => {
    await expect(
      probeThreadStatus({ status: { type: "active", activeFlags: [] }, cwd: "/repo/other" }),
    ).resolves.toEqual({
      supported: true,
      hasLiveSession: false,
    });
  });

  test("does not resolve the directories of a thread that is not live", async () => {
    for (const status of [
      { type: "idle" },
      { type: "notLoaded" },
      { type: "systemError" },
    ] as const) {
      await expect(
        probeThreadStatus({
          status,
          cwd: "/private/repo/worktree",
          directoriesMatch: deletedDirectoryMatch,
        }),
      ).resolves.toEqual({ supported: true, hasLiveSession: false });
    }
  });

  test("reports a directory failure for a live thread", async () => {
    await expect(
      probeThreadStatus({
        status: { type: "active", activeFlags: [] },
        cwd: "/private/repo/worktree",
        directoriesMatch: deletedDirectoryMatch,
      }),
    ).rejects.toThrow("ENOENT");
  });

  test("reports missing Codex threads as inactive", async () => {
    await expect(
      Effect.runPromise(
        probeCodexSessionStatus({
          directoriesMatch,
          codexAppServer: {
            request() {
              return Effect.fail(
                new HostOperationError({
                  operation: "codexAppServer.request",
                  message:
                    "Codex app-server request thread/read failed for runtime runtime-1: thread not found",
                  details: { method: "thread/read" },
                }),
              );
            },
          },
          runtimeId: "runtime-1",
          externalSessionId: "thread-missing",
          workingDirectory: "/repo/worktree",
        }),
      ),
    ).resolves.toEqual({
      supported: true,
      hasLiveSession: false,
    });
  });
});
