import { expect, test } from "bun:test";
import { Effect } from "effect";
import { readRunnerFailure } from "../../../application/runners/runner-failure";
import { runnerOperationError } from "../../../effect/host-errors";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { createTestRunnerRegistry } from "../../../test-support/runner-registry";
import { withRunner } from "../../../ports/runner-registry-port";
import { createRoutedRunnerCalls } from "./routed-runner";

const scope = { runnerId: TEST_RUNNER_ID, workspaceId: "repo" };

/** The link ends after the runner got the request and before its reply. */
const loseLink = async () => {
  const { registry, detached } = createTestRunnerRegistry([scope]);
  const connection = await Effect.runPromise(registry.resolve(scope));
  const lost = (command: string) =>
    detached(connection).pipe(
      Effect.andThen(Effect.fail(runnerOperationError(command, { message: "Connection lost." }))),
    );
  connection.link.runner.invoke = lost;
  connection.link.relayCommand = lost;
  return createRoutedRunnerCalls(registry);
};

const kindOf = async (work: Effect.Effect<unknown, Error>) =>
  readRunnerFailure(await Effect.runPromise(Effect.flip(work)))?.kind;

test.each([
  ["path_check", "runner_offline"],
  ["git_check", "runner_offline"],
  ["runtime_executables_check", "runner_offline"],
  ["agent_session_describe_generated_images", "runner_offline"],
  ["terminal_prepare_path_input", "runner_offline"],
  ["workspace_resolve_local_attachment_path", "runner_offline"],
  ["agent_assets_mcp_connections", "runner_offline"],
  ["agent_session_live_refresh", "runner_offline"],
  ["filesystem_refresh_tree", "runner_offline"],
  ["agent_runtime_generate_text", "outcome_unknown"],
  ["filesystem_write_text_file", "outcome_unknown"],
  ["terminal_create", "outcome_unknown"],
] as const)("a lost %s reply reports %s", async (command, kind) => {
  const calls = await loseLink();
  expect(await kindOf(calls.relayCommand(command, scope))).toBe(kind);
});

test("a lost snapshot or fork target leaves nothing to check, and a lost fork can", async () => {
  const ref = {
    ...scope,
    runtimeKind: "codex" as const,
    externalSessionId: "s",
    workingDirectory: "/repo",
  };
  const read = await loseLink();
  expect(await kindOf(read.runner.invoke("live.attach", { scope }))).toBe("runner_offline");
  const target = await loseLink();
  expect(
    await kindOf(
      target.runner.invoke("live.sideChatFork", {
        input: {
          ...ref,
          sessionScope: { kind: "repository", workspaceId: "repo" },
          runtimeProfileId: "codex",
          active: false,
          acceptedMessageId: "message",
        },
      }),
    ),
  ).toBe("runner_offline");
  const write = await loseLink();
  expect(
    await kindOf(
      write.runner.invoke("live.updateSessionTitle", {
        input: { ...ref, title: "New" },
        events: [],
      }),
    ),
  ).toBe("outcome_unknown");
});

test("a runner without transfer support receives the original screenshot request", async () => {
  const { registry } = createTestRunnerRegistry([scope]);
  const connection = await Effect.runPromise(registry.resolve(scope));
  let received: unknown;
  const exchange: typeof connection.link.exchange = (resource) => {
    received = resource;
    return Effect.fail(runnerOperationError("local_image_read", { message: "end of test" }));
  };
  Object.assign(connection.link, { exchange });
  const path = "/original.png";
  await Effect.runPromise(
    Effect.flip(
      createRoutedRunnerCalls(registry).relayCommand("local_image_read", {
        runnerId: scope.runnerId,
        path,
        screenshot: { workspaceId: scope.workspaceId, fileName: "original.png" },
      }),
    ),
  );
  expect(received).toEqual({
    purpose: "file",
    command: "local_image_read",
    args: { runnerId: scope.runnerId, path },
  });
});

test("a runner without the merge target update refuses it before the merge", async () => {
  const { registry } = createTestRunnerRegistry([scope]);
  const connection = await Effect.runPromise(registry.resolve(scope));
  const update = createRoutedRunnerCalls(registry).runner.invoke("taskGit.updateMergeTarget", {
    repoPath: "/repo",
    remote: "origin",
    branch: "main",
  });
  expect(await kindOf(withRunner(connection, update))).toBe("function_unavailable");
});
