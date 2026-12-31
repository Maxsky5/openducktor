import {
  DEFAULT_REMOTE_PORT,
  runnerIdSchema,
  runnerSecretSchema,
  serverAccessEnableInputSchema,
  type RemoteAccessEnableInput,
} from "@openducktor/contracts";
import type { ServerOwnerCommand } from "@openducktor/host";

type ServiceInvocation =
  | { mode: "browser"; profile: string }
  | { mode: "server"; listen: RemoteAccessEnableInput; secretKeyFile?: string | undefined }
  | { mode: "owner"; command: ServerOwnerCommand; instance?: string | undefined }
  | {
      mode: "runner";
      profile: string;
      server?: string | undefined;
      token?: string | undefined;
      noSandbox?: true;
      allowHttp: boolean;
      secretKeyFile?: string | undefined;
    };
type ServiceOptions = ServiceInvocation & { configDir?: string | undefined };

const readFlags = (args: string[], allowed: string[]) => {
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (!allowed.includes(flag) || flags.has(flag))
      throw new Error("Unrecognized or repeated option. See openducktor --help.");
    if (flag === "--allow-http" || flag === "--no-browser-sandbox") {
      flags.set(flag, "true");
      continue;
    }
    const value = args[++i];
    if (!value?.trim() || (value.startsWith("--") && flag !== "--token"))
      throw new Error(`Provide a value for ${flag}.`);
    flags.set(flag, value);
  }
  return flags;
};

const id = (value: string | undefined, flag: string) => {
  if (value !== undefined && !runnerIdSchema.safeParse(value).success)
    throw new Error(`Use a valid UUID for ${flag}.`);
  return value;
};

export const parseServiceOptions = ([mode, ...args]: string[]): ServiceOptions => {
  if (mode === "runner" || mode === "browser") {
    if (mode === "browser" && args.shift() !== "setup")
      throw new Error("Use npx @openducktor/web browser setup.");
    const flags = readFlags(
      args,
      mode === "browser"
        ? ["--profile", "--config-dir"]
        : [
            "--no-browser-sandbox",
            "--server",
            "--token",
            "--config-dir",
            "--profile",
            "--secret-key-file",
            "--allow-http",
          ],
    );
    const configDir = flags.get("--config-dir");
    const profile = flags.get("--profile") ?? "default";
    if (configDir && flags.has("--profile"))
      throw new Error("Choose either --profile or --config-dir for a runner.");
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(profile))
      throw new Error(
        "Use a profile name with up to 64 letters, numbers, underscores or hyphens. Start with a letter or number.",
      );
    if (mode === "browser") return { mode, configDir, profile };
    const server = flags.get("--server");
    const token = flags.get("--token");
    if (token !== undefined && (!server || !runnerSecretSchema.safeParse(token).success))
      throw new Error(
        "Use --server <url> with a valid registration token. Omit both flags to reconnect.",
      );
    if (flags.has("--allow-http") && !server)
      throw new Error("Use --allow-http with an explicit --server URL when registering.");
    return {
      mode,
      configDir,
      profile,
      server,
      token,
      secretKeyFile: flags.get("--secret-key-file"),
      allowHttp: flags.has("--allow-http"),
      ...(flags.has("--no-browser-sandbox") && { noSandbox: true as const }),
    };
  }
  if (mode !== "server") throw new Error("Use openducktor server or openducktor runner.");
  const operation = args[0];
  if (operation === "pair" || operation === "stop-pairing" || operation === "token") {
    const action = args[1];
    let command: ServerOwnerCommand;
    const ownerFlags = ["--config-dir", "--instance"];
    if (operation !== "token") {
      command = { type: operation };
      args.shift();
    } else if (action === "create") {
      command = { type: "token-create" };
      ownerFlags.push("--runner");
      args.splice(0, 2);
    } else if (action === "revoke" && args[2]) {
      command = { type: "token-revoke", tokenId: id(args[2], "token ID")! };
      args.splice(0, 3);
    } else throw new Error("Use server token create or server token revoke <token-id>.");
    const flags = readFlags(args, ownerFlags);
    if (command.type === "token-create")
      command.targetRunnerId = id(flags.get("--runner"), "--runner");
    return {
      mode: "owner",
      command,
      configDir: flags.get("--config-dir"),
      instance: id(flags.get("--instance"), "--instance"),
    };
  }
  const flags = readFlags(args, [
    "--port",
    "--host",
    "--remote-endpoint",
    "--config-dir",
    "--secret-key-file",
  ]);
  const port = flags.get("--port") ?? String(DEFAULT_REMOTE_PORT);
  if (!/^\d+$/.test(port)) throw new Error("Use a port from 0 to 65535.");
  const result = serverAccessEnableInputSchema.safeParse({
    listenHost: flags.get("--host") ?? "127.0.0.1",
    listenPort: Number(port),
    publicEndpoint: flags.get("--remote-endpoint"),
  });
  if (!result.success)
    throw new Error(
      "Check --host, --port and --remote-endpoint. Use a valid listening address and port and a complete public URL for a proxy or wildcard bind.",
    );
  return {
    mode,
    configDir: flags.get("--config-dir"),
    secretKeyFile: flags.get("--secret-key-file"),
    listen: result.data,
  };
};
