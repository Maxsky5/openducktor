import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";

export type Bytes = AsyncIterable<Uint8Array>;
export type Options = {
  index?: string;
  input?: string | Buffer | Bytes;
  output?: (chunk: Buffer) => Promise<void>;
  signal?: AbortSignal;
};

function inputChunks(input: Options["input"]): Bytes | Buffer[] {
  // Even a zero-byte write can fail with EPIPE if Git has already exited.
  if (input === undefined) return [];
  if (!(input instanceof Object)) return [Buffer.from(input)];
  if (Buffer.isBuffer(input)) return [input];
  return input;
}

export async function git(cwd: string, args: string[], options: Options = {}): Promise<Buffer> {
  const child = spawn("git", ["--no-optional-locks", "--literal-pathspecs", ...args], {
    cwd,
    signal: options.signal,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_NO_LAZY_FETCH: "1",
      GIT_AUTHOR_NAME: "OpenDucktor",
      GIT_AUTHOR_EMAIL: "transfer@localhost",
      GIT_COMMITTER_NAME: "OpenDucktor",
      GIT_COMMITTER_EMAIL: "transfer@localhost",
      ...(options.index && { GIT_INDEX_FILE: options.index }),
    },
  });
  let error = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    if (error.length < 4096) error += chunk;
  });
  const result = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`Git ${args[0]} failed in ${cwd}. ${error}`)),
    );
  });
  const parts: Buffer[] = [];
  const readOutput = async () => {
    for await (const chunk of child.stdout) {
      if (options.output) await options.output(chunk);
      else parts.push(chunk);
    }
  };
  try {
    await Promise.all([result, pipeline(inputChunks(options.input), child.stdin), readOutput()]);
  } catch (cause) {
    child.kill();
    throw cause;
  }
  return Buffer.concat(parts);
}

export const run = async (cwd: string, args: string[], options?: Options): Promise<string> =>
  (await git(cwd, args, options)).toString().trimEnd();
export const lines = (text: string): string[] => text.split("\n").filter(Boolean);
export const names = (bytes: Buffer): string[] =>
  new TextDecoder("utf-8", { fatal: true }).decode(bytes).split("\0").filter(Boolean);
