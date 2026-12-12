import { describe, expect, test } from "bun:test";
import type { HostCommandArgs, HostCommandName, TerminalSummary } from "@openducktor/contracts";
import { createHostClient } from "./index";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

const summary: TerminalSummary = {
  terminalId: "terminal-1",
  label: "Shell 1",
  context: { workspaceId: "repo", taskId: "task-1" },
  initialWorkingDir: "/repo/worktree",
  createdAt: "2026-07-12T00:00:00.000Z",
  lifecycle: "running",
  exit: null,
  startedBy: "user",
};

describe("host client terminal operations", () => {
  test("validates create request and response", async () => {
    const calls: Array<{
      command: HostCommandName;
      input: Exclude<HostCommandArgs, undefined> | undefined;
    }> = [];
    const client = createHostClient(async (command, input, resultSchema) => {
      calls.push({ command, input });
      return resultSchema.parse({
        ref: { runnerId: RUNNER_ID, terminalId: "terminal-1" },
        summary,
        list: { hostInstanceId: "host-1", revision: 1, terminals: [summary] },
      });
    });
    await expect(
      client.terminalCreate({
        runnerId: RUNNER_ID,
        workingDir: "/repo/worktree",
        context: { workspaceId: "repo", taskId: "task-1" },
      }),
    ).resolves.toEqual({
      ref: { runnerId: RUNNER_ID, terminalId: "terminal-1" },
      summary,
      list: { hostInstanceId: "host-1", revision: 1, terminals: [summary] },
    });
    expect(calls).toEqual([
      {
        command: "terminal_create",
        input: {
          runnerId: RUNNER_ID,
          workingDir: "/repo/worktree",
          context: { workspaceId: "repo", taskId: "task-1" },
        },
      },
    ]);
    await expect(
      client.terminalCreate({
        runnerId: RUNNER_ID,
        workingDir: " ",
        context: { workspaceId: "repo", taskId: "task-1" },
      }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(1);

    const malformedClient = createHostClient(async (_command, _input, resultSchema) =>
      resultSchema.parse({ ref: { runnerId: RUNNER_ID, terminalId: "terminal-1" } }),
    );
    await expect(
      malformedClient.terminalCreate({
        runnerId: RUNNER_ID,
        workingDir: "/repo/worktree",
        context: {},
      }),
    ).rejects.toThrow();
  });

  test("routes list, path input, and close commands", async () => {
    const client = createHostClient(async (command, _input, resultSchema) => {
      if (command === "terminal_list") {
        return resultSchema.parse({ hostInstanceId: "host-1", revision: 1, terminals: [summary] });
      }
      if (command === "terminal_prepare_path_input") {
        return resultSchema.parse({ text: "'/tmp/image.png'" });
      }
      if (command === "terminal_close")
        return resultSchema.parse({
          closed: true,
          list: { hostInstanceId: "host-1", revision: 2, terminals: [] },
        });
      throw new Error(`Unexpected ${command}`);
    });
    await expect(
      client.terminalList({
        runnerId: RUNNER_ID,
        filter: { kind: "task", workspaceId: "repo", taskId: "task-1" },
      }),
    ).resolves.toEqual({
      hostInstanceId: "host-1",
      revision: 1,
      terminals: [summary],
    });
    await expect(
      client.terminalPreparePathInput({
        runnerId: RUNNER_ID,
        terminalId: "terminal-1",
        paths: ["/tmp/image.png"],
      }),
    ).resolves.toEqual({ text: "'/tmp/image.png'" });
    await expect(
      client.terminalClose({
        runnerId: RUNNER_ID,
        terminalId: "terminal-1",
        confirmTerminate: true,
      }),
    ).resolves.toEqual({
      closed: true,
      list: { hostInstanceId: "host-1", revision: 2, terminals: [] },
    });
  });

  test("preserves a typed close-confirmation outcome", async () => {
    const calls: Array<{
      command: HostCommandName;
      input: Exclude<HostCommandArgs, undefined> | undefined;
    }> = [];
    const client = createHostClient(async (command, input, resultSchema) => {
      calls.push({ command, input });
      return resultSchema.parse({ closed: false, confirmationRequired: true });
    });

    await expect(
      client.terminalClose({
        runnerId: RUNNER_ID,
        terminalId: "terminal-1",
        confirmTerminate: false,
      }),
    ).resolves.toEqual({ closed: false, confirmationRequired: true });
    expect(calls).toEqual([
      {
        command: "terminal_close",
        input: { runnerId: RUNNER_ID, terminalId: "terminal-1", confirmTerminate: false },
      },
    ]);
  });

  test("rejects malformed host responses", async () => {
    const client = createHostClient(async (_command, _input, resultSchema) =>
      resultSchema.parse({ terminals: [] }),
    );
    await expect(
      client.terminalList({ runnerId: RUNNER_ID, filter: { kind: "all" } }),
    ).rejects.toThrow();
  });
});
