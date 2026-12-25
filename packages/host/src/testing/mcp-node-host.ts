import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Starts the bridge of `mcp-connection-host.fixture.ts` in a Node process. Users run the host in
 * Node, and its sockets differ from the ones of Bun. `stop` ends its input and gives its last output.
 */
export const startNodeMcpHost = async () => {
  const node = Bun.which("node");
  if (node === null) throw new Error("This test needs Node on PATH.");
  const directory = await mkdtemp(path.join(tmpdir(), "odt-mcp-node-host-"));
  const result = await Bun.build({
    entrypoints: [path.join(import.meta.dir, "mcp-connection-host.fixture.ts")],
    outdir: directory,
    target: "node",
    naming: "host.mjs",
  });
  if (!result.success) throw new AggregateError(result.logs, "The host bundle build failed.");
  const host = Bun.spawn([node, path.join(directory, "host.mjs")], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const errors = new Response(host.stderr).text();
  const output = host.stdout.pipeThrough(new TextDecoderStream()).getReader();
  const url = ((await output.read()).value ?? "").trim();
  return {
    url,
    stop: async () => {
      host.stdin.end();
      const rest = (await output.read()).value;
      const ended = { exit: await host.exited, errors: await errors, rest };
      await rm(directory, { recursive: true, force: true });
      return ended;
    },
  };
};
