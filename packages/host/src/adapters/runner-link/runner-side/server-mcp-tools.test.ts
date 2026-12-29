import { expect, test } from "bun:test";
import { Effect } from "effect";
import { openRunnerCoreLink, type RunnerCoreLink } from "../../../test-support/runner-core-link";
import { createServerMcpToolForwarder } from "./server-mcp-tools";

const call = {
  toolName: "odt_create_task",
  workspaceId: "repo",
  body: { workspaceId: "repo", title: "Login" },
  caller: null,
} as const;

test("asks the agent to repeat a tool call only when the call was not sent", async () => {
  const created: string[] = [];
  const link: RunnerCoreLink = await openRunnerCoreLink({}, undefined, {
    "mcp.toolInvoke": ({ toolName }) =>
      Effect.sync(() => {
        created.push(toolName);
        // The network drops before the reply of a call that the server ran.
        link.close();
        return { status: "ok" as const, payload: { id: "task-1" } };
      }),
  });
  const forward = createServerMcpToolForwarder(link.server);
  const failure = () => Effect.runPromise(Effect.flip(forward(call)));

  const lost = await failure();
  expect(created).toEqual(["odt_create_task"]);
  expect(lost.message).toBe(
    "The result of odt_create_task is unknown: The host closed the runner link. The OpenDucktor server may have run it. Read the current task or session before you call the tool again.",
  );

  const unsent = await failure();
  expect(created).toHaveLength(1);
  expect(unsent.message).toBe(
    "The OpenDucktor server is not reachable, so odt_create_task did not run: The host closed the runner link. Check that OpenDucktor runs, then call the tool again.",
  );
});
