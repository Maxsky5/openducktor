import { expect } from "bun:test";

/** Runs a Bun child process that must succeed without error output, and returns its output. */
export const runBunChild = async (
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; cwd?: string; timeout?: number },
): Promise<string> => {
  const child = Bun.spawn([process.execPath, ...args], {
    timeout: 4_000,
    ...options,
    stdout: "pipe",
    stderr: "pipe",
    killSignal: "SIGKILL",
  });
  try {
    const [output, error, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ code, error }).toEqual({ code: 0, error: "" });
    return output;
  } finally {
    child.kill();
    await child.exited;
  }
};
