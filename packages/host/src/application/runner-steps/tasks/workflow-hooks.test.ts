import { expect, test } from "bun:test";
import { Effect } from "effect";
import { createBuildSystemCommands } from "../../tasks/test-support/task-workflow-harness";
import { createWorktreeHooks } from "./workflow-hooks";

/** Runs one before worktree removal command and returns the started commands. */
const runCommand = async (command: string, platform: NodeJS.Platform) => {
  const calls: unknown[] = [];
  await Effect.runPromise(
    createWorktreeHooks(createBuildSystemCommands(calls), platform).runBeforeRemovalHooks({
      worktreePath: "/worktrees/repo/task-1",
      commands: [command],
    }),
  );
  return calls;
};

test.each([
  [
    String.raw`sh -c 'find . -name "*.tmp" -exec rm {} \;'`,
    ["sh", "-c", String.raw`find . -name "*.tmp" -exec rm {} \;`],
  ],
  [
    String.raw`sh -c "printf 'a\tb' > \"\$HOME/x\""`,
    ["sh", "-c", String.raw`printf 'a\tb' > "$HOME/x"`],
  ],
  [String.raw`rm -rf build\ output \"a\"`, ["rm", "-rf", "build output", '"a"']],
])("reads backslashes as a POSIX shell in %s", async (command, [program, ...args]) => {
  expect(await runCommand(command, "linux")).toMatchObject([{ command: program, args }]);
});

test.each([
  [String.raw`C:\tools\clean.exe --all`, [String.raw`C:\tools\clean.exe`, "--all"]],
  [
    String.raw`"C:\Program Files\tool\clean.exe" "say \"hi\""`,
    [String.raw`C:\Program Files\tool\clean.exe`, 'say "hi"'],
  ],
  [
    String.raw`robocopy \\server\share\cache cache`,
    ["robocopy", String.raw`\\server\share\cache`, "cache"],
  ],
])("keeps the backslashes of Windows paths in %s", async (command, [program, ...args]) => {
  expect(await runCommand(command, "win32")).toMatchObject([{ command: program, args }]);
});
