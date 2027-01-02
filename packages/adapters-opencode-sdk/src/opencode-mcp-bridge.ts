import type { OpenCodeClient } from "@opencode/client";
import {
  isWorkflowDesignerSessionScope,
  ODT_ROUTINE_APPROVAL_TIMEOUT_MS,
  ODT_WORKFLOWS_MCP_SERVER_NAME,
} from "@openducktor/contracts";
import {
  type RuntimeSessionScope,
  compareRuntimeVersion,
  type ManagedMcpServer,
  type ManagedMcpServerResolver,
  toManagedMcpHttpServer,
  toWorkflowsMcpEnvironment,
} from "@openducktor/core";
import { operationError } from "./opencode-client";

/** The workspace binding of the OpenDucktor MCP servers of one directory. */
export type McpOwner = {
  runnerId: string;
  workspaceId: string;
  workingDirectory: string;
  sessionScope?: RuntimeSessionScope | undefined;
};

type McpServerName = "openducktor" | typeof ODT_WORKFLOWS_MCP_SERVER_NAME;

type BaseConfig = () => Promise<ManagedMcpServer>;

/**
 * The first OpenCode release that sends the arguments of an MCP tool call in its permission request
 * (`metadata.input` in `packages/core/src/tool/mcp.ts`, commit 328f74c2, "pass tool input as
 * permission metadata"). OpenDucktor binds each one-time approval of a Workflow designer approval
 * tool to these arguments, so an older server cannot run such a tool.
 */
export const OPENCODE_WORKFLOW_DESIGNER_MINIMUM_VERSION = "2.0.30";

/** How long the bridge can stay `pending` before the install fails. */
const MCP_CONNECT_TIMEOUT_MS = 30_000;

export const createChangeWaiter = (timeoutMs: number) => {
  const waiters = new Set<() => void>();
  let version = 0;
  return {
    version: () => version,
    wake: () => {
      version++;
      for (const wake of waiters) wake();
      waiters.clear();
    },
    wait: (seen: number, onTimeout: () => Error) =>
      seen !== version
        ? Promise.resolve()
        : new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              waiters.delete(wake);
              reject(onTimeout());
            }, timeoutMs);
            const wake = () => {
              clearTimeout(timer);
              resolve();
            };
            waiters.add(wake);
          }),
  };
};

/**
 * The OpenDucktor MCP servers of each directory of one OpenCode runtime. OpenCode keeps a server
 * that `mcp.add` installs only in the services of the location of its directory
 * (`packages/core/src/mcp/index.ts`). OpenCode shuts down an idle location and sends
 * `location.shutdown`, so the next use of the directory installs the server again.
 *
 * `mcp.add` has no session field, so every session of the directory sees the tools of a server.
 * The bridge installs `openducktor_workflows` only when a Workflow designer session needs it. The
 * mandatory session rules deny its tools in every other session.
 */
export const createOpenCodeMcpBridge = ({
  client,
  resolveMcpServerConfig,
  serverVersion,
  isClosed,
}: {
  readonly client: () => OpenCodeClient;
  /** Resolves `openducktor`. `openducktor_workflows` runs the same command in its server mode. */
  readonly resolveMcpServerConfig: ManagedMcpServerResolver;
  readonly serverVersion: () => string;
  /** Tells if the runtime connection was released or closed. */
  readonly isClosed: () => boolean;
}) => {
  const owners = new Map<string, McpOwner>();
  /** The installs that run, by server and directory. */
  const installations = new Map<string, Promise<void>>();
  /** The servers and directories whose current location has the server. */
  const installed = new Set<string>();
  const waiter = createChangeWaiter(MCP_CONNECT_TIMEOUT_MS);
  /** Resolves the `openducktor` config of `owner` once, on the first install that needs it. */
  const lazyBaseConfig = (owner: McpOwner): BaseConfig => {
    let config: Promise<ManagedMcpServer> | undefined;
    return () => (config ??= resolveMcpServerConfig(owner.workspaceId));
  };
  const key = (server: McpServerName, directory: string) => JSON.stringify([server, directory]);

  const waitForChange = (seen: number, server: McpServerName, identity: McpOwner) =>
    waiter.wait(seen, () =>
      operationError(
        identity,
        `connect the '${server}' MCP server`,
        "runtime_unavailable",
        "The native MCP connection remained pending.",
        "Check the MCP bridge in Diagnostics, then restart the selected runtime.",
      ),
    );

  const connect = async (
    server: McpServerName,
    identity: McpOwner,
    owner: McpOwner,
    baseConfig: BaseConfig,
  ) => {
    const directory = identity.workingDirectory;
    const location = { directory };
    const serverKey = key(server, directory);
    const requireCurrent = () => {
      if (owners.get(directory) !== owner || isClosed())
        throw operationError(
          identity,
          `bind the '${server}' MCP server`,
          "runtime_unavailable",
          "The native MCP binding changed during setup. Restart OpenCode from Diagnostics.",
        );
    };
    const install = async () => {
      const existing = await client().mcp.list({ location });
      if (existing.data.some((item) => item.name === server))
        throw operationError(
          identity,
          `install the '${server}' MCP server`,
          "policy_failed",
          `The native configuration already contains an MCP server named '${server}'.`,
          "Rename or remove the conflicting user MCP server, then restart the selected runtime.",
        );
      const { environment } = await baseConfig();
      const endpoint = toManagedMcpHttpServer(
        server === "openducktor" ? environment : toWorkflowsMcpEnvironment(environment),
      );
      requireCurrent();
      await client().experimental.mcp.add({
        server,
        location,
        config: {
          type: "remote",
          ...endpoint,
          // OpenCode otherwise looks for a sign-in after a refused request.
          oauth: false,
          codemode: false,
          // A Routine change waits for the user. OpenCode has one limit for each server, and the
          // MCP bridge ends the other tools after at most 35 seconds.
          timeout: { execution: ODT_ROUTINE_APPROVAL_TIMEOUT_MS },
        },
      });
      requireCurrent();
      installed.add(serverKey);
    };
    while (!isClosed()) {
      const seen = waiter.version();
      if (!installed.has(serverKey)) await install();
      const list = await client().mcp.list({ location });
      requireCurrent();
      const listed = list.data.find((item) => item.name === server);
      if (!listed) {
        // A location shutdown during the read dropped the server that the install added.
        if (!installed.has(serverKey)) continue;
        throw operationError(
          identity,
          `connect the '${server}' MCP server`,
          "policy_failed",
          "The installed native MCP override is missing.",
          "Restart the selected runtime and retry.",
        );
      }
      if (listed.status.status === "connected") return;
      if (listed.status.status !== "pending")
        throw operationError(
          identity,
          `connect the '${server}' MCP server`,
          "policy_failed",
          "error" in listed.status
            ? listed.status.error
            : `Native MCP status: ${listed.status.status}.`,
          "Check the MCP bridge in Diagnostics, then restart the selected runtime.",
        );
      await waitForChange(seen, server, identity);
    }
    throw operationError(
      identity,
      `connect the '${server}' MCP server`,
      "runtime_unavailable",
      "The owned runtime connection closed.",
    );
  };

  /** Installs and connects one server of the directory of `ref`. One install per server runs. */
  const ensureServer = (
    server: McpServerName,
    ref: McpOwner,
    baseConfig: BaseConfig,
  ): Promise<void> => {
    const directory = ref.workingDirectory;
    let owner = owners.get(directory);
    if (owner && (owner.runnerId !== ref.runnerId || owner.workspaceId !== ref.workspaceId))
      return Promise.reject(
        operationError(
          ref,
          `bind the '${server}' MCP server`,
          "identity_mismatch",
          `The directory belongs to workspace '${owner.workspaceId}'. Open it from its owning workspace, or restart OpenCode after its sessions end.`,
        ),
      );
    if (!owner) {
      owner = { ...ref };
      owners.set(directory, owner);
    }
    const serverKey = key(server, directory);
    const running = installations.get(serverKey);
    if (running) return running;
    const installation = connect(server, ref, owner, baseConfig).finally(() =>
      installations.delete(serverKey),
    );
    installations.set(serverKey, installation);
    return installation;
  };

  /** The servers that the session of `ref` needs. A Workflow designer session needs a newer server. */
  const serversOf = (ref: McpOwner): McpServerName[] => {
    if (!isWorkflowDesignerSessionScope(ref.sessionScope)) return ["openducktor"];
    const version = serverVersion();
    if (!compareRuntimeVersion(version, OPENCODE_WORKFLOW_DESIGNER_MINIMUM_VERSION)?.supported)
      throw operationError(
        ref,
        "start a Workflow designer session",
        "unsupported_operation",
        `Workflow designer sessions need OpenCode ${OPENCODE_WORKFLOW_DESIGNER_MINIMUM_VERSION} or later. The connected OpenCode server is version ${version}.`,
        `Update OpenCode to ${OPENCODE_WORKFLOW_DESIGNER_MINIMUM_VERSION} or later, restart the runtime, then open the Workflow designer session again.`,
      );
    return ["openducktor", ODT_WORKFLOWS_MCP_SERVER_NAME];
  };

  return {
    /** Installs and connects the servers that the session of `ref` needs in its directory. */
    ensure: async (ref: McpOwner): Promise<void> => {
      const baseConfig = lazyBaseConfig(ref);
      await Promise.all(serversOf(ref).map((server) => ensureServer(server, ref, baseConfig)));
    },
    /** Installs the servers again when OpenCode shut down the location of an installed directory. */
    restore: async (ref: McpOwner): Promise<void> => {
      if (!owners.has(ref.workingDirectory)) return;
      const baseConfig = lazyBaseConfig(ref);
      await Promise.all(
        serversOf(ref)
          .filter((server) => !installed.has(key(server, ref.workingDirectory)))
          .map((server) => ensureServer(server, ref, baseConfig)),
      );
    },
    /** OpenCode reported an MCP status change, so a pending connection can read it again. */
    statusChanged: waiter.wake,
    /** OpenCode shut down the services of the location of `directory`, with their MCP servers. */
    locationShutdown: (directory: string): void => {
      installed.delete(key("openducktor", directory));
      installed.delete(key(ODT_WORKFLOWS_MCP_SERVER_NAME, directory));
      waiter.wake();
    },
    /** Ends every wait, because the runtime connection closed. */
    close: (): void => {
      owners.clear();
      waiter.wake();
    },
  };
};
