import { connectServer, createServer, toErrorMessage } from "@openducktor/mcp-server";

type CliArgs = NonNullable<Parameters<typeof createServer>[0]>;

const parseCliArgs = (argv: string[]): CliArgs => {
  const next: CliArgs = {};

  for (let index = 0; index < argv.length; index += 1) {
    const current = argv[index];
    if (!current) {
      continue;
    }

    const value = argv[index + 1];
    if (!value) {
      continue;
    }

    if (current === "--workspace-id") {
      next.workspaceId = value;
      index += 1;
      continue;
    }

    if (current === "--host-url") {
      next.hostUrl = value;
      index += 1;
      continue;
    }

    if (current === "--host-token") {
      next.hostToken = value;
      index += 1;
      continue;
    }

    if (current === "--server") {
      next.server = value;
      index += 1;
    }
  }

  return next;
};

const startMcp = async (args: CliArgs = {}): Promise<void> => {
  await connectServer(await createServer(args));
};

if (import.meta.main) {
  const context = parseCliArgs(process.argv.slice(2));
  void startMcp(context).catch((error) => {
    // MCP stdio requires stderr for diagnostics.
    console.error(`[openducktor-mcp] ${toErrorMessage(error)}`);
    process.exit(1);
  });
}
