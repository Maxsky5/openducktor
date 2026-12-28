import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE,
  LOCAL_ATTACHMENT_UNAVAILABLE_REASON,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import { createRemoteLocalAttachments } from "../../../adapters/runner-link/server-side/remote-local-attachments";
import { createRemoteTerminalPort } from "../../../adapters/runner-link/server-side/remote-terminal-port";
import { makePty } from "../../../application/terminals/test-support/terminal-service-harness";
import { HostValidationError, SettingsFileError } from "../../../effect/host-errors";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { createRunnerWorkspaceToolsTestDouble } from "../../../test-support/runner-machine-test-ports";
import { relayRunnerCommands } from "../../../test-support/relay-runner-commands";

const links: RunnerCoreLink[] = [];
let root = "";

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "odt-workspace-tools-")));
});

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

type ServerRequests = NonNullable<Parameters<typeof openRunnerCoreLink>[2]>;

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

/** A server router that relays the workspace tool commands to a runner core with a fake PTY. */
const openWorkspaceTools = async (serverRequests: ServerRequests = {}) => {
  const pty = makePty();
  const link = await openRunnerCoreLink(
    {
      workspaceTools: createRunnerWorkspaceToolsTestDouble({
        terminalPty: pty.port,
        stageDirectory: root,
      }),
    },
    undefined,
    serverRequests,
  );
  links.push(link);
  return {
    link,
    pty,
    ...relayRunnerCommands(link),
  };
};

const settingsFailure = new SettingsFileError({
  reason: "invalid",
  path: "/config/config.json",
  message: "Correct config.json and restart OpenDucktor.",
});

describe("workspace tool runner services", () => {
  test("reads the workspace of a task terminal from the server", async () => {
    const tools = await openWorkspaceTools({
      "settings.repoConfigRead": () => Effect.fail(settingsFailure),
    });

    expect(
      await tools.failure("terminal_create", {
        workingDir: root,
        context: { workspaceId: "repo", taskId: "task-1" },
      }),
    ).toMatchObject({
      message: `Cannot read Workspace repo: ${settingsFailure.message}`,
      failure: { kind: "terminal", terminalFailure: { code: "task_worktree_unavailable" } },
    });
  });

  test("holds a terminal cleanup until the server releases it", async () => {
    const tools = await openWorkspaceTools();
    const terminals = createRemoteTerminalPort(tools.link.runner);

    expect(
      await run(
        Effect.scoped(
          terminals.acquireWorkspaceSessionCleanup({ workspaceId: "repo", sessionId: "chat-1" }),
        ),
      ),
    ).toEqual({ closedTerminalIds: [] });
  });

  test("stages and resolves local attachments on the runner", async () => {
    const tools = await openWorkspaceTools();
    const attachments = createRemoteLocalAttachments(tools.link.runner);

    const staged = z
      .object({ path: z.string() })
      .parse(
        (
          await run(
            tools.link.exchange({ purpose: "attachment", name: "notes.txt", size: 5 }, (stream) =>
              stream.write(Buffer.from("notes")),
            ),
          )
        ).result,
      );
    expect(path.dirname(staged.path)).toBe(root);
    expect(await run(attachments.resolve({ path: staged.path }))).toEqual(staged);
    expect(
      await tools.invoke("workspace_resolve_local_attachment_path", { path: staged.path }),
    ).toEqual(staged);

    const outside = await run(Effect.flip(attachments.resolve({ path: import.meta.path })));
    expect(outside).toBeInstanceOf(HostValidationError);
    expect(outside).toMatchObject({
      message: LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE,
      details: { reason: LOCAL_ATTACHMENT_UNAVAILABLE_REASON },
    });
    expect(
      await tools.failure("workspace_resolve_local_attachment_path", { path: import.meta.path }),
    ).toMatchObject({ message: LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE });
  });
});
