import { spawn } from "node:child_process";
import { Effect } from "effect";

type ProcessCommandResult = {
  status: number | null;
  stdout: Buffer;
  stderr: Buffer;
  error?: Error;
};

export type ProcessCommandRunner = (
  command: string,
  args: string[],
) => Effect.Effect<ProcessCommandResult>;

/** Runs a command that reads or stops processes, and collects its output. */
export const runProcessCommand: ProcessCommandRunner = (command, args) =>
  Effect.callback<ProcessCommandResult>((resume, signal) => {
    // Shutdown inspects process trees after a terminal signal. In its own process group, a
    // repeated Ctrl+C cannot kill the inspection and make the runtime stop fail. `execFile`
    // ignores `detached`, so this runner uses `spawn`.
    const child = spawn(command, args, {
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    let settled = false;
    const finish = (status: number, error?: Error): void => {
      if (settled) return;
      settled = true;
      const result: ProcessCommandResult = {
        status,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      };
      if (error) {
        result.error = error;
      }
      resume(Effect.succeed(result));
    };
    child.once("error", (error) => finish(1, error));
    child.once("close", (code, exitSignal) => {
      if (code === 0) {
        finish(0);
        return;
      }
      const reason = exitSignal ? `signal ${exitSignal}` : `exit code ${code}`;
      finish(code ?? 1, new Error(`Command failed with ${reason}: ${command} ${args.join(" ")}`));
    });
    const abort = (): void => {
      child.kill();
    };
    signal.addEventListener("abort", abort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", abort));
  });
