import {
  isOdtRoutineToolName,
  type OdtToolSupport,
  isOdtSubagentToolName,
  mcpBridgeDiscoveryFileSchema,
  ODT_MCP_BRIDGE_VERSION,
  ODT_MCP_TOOL_NAMES,
  type OdtHostBridgeReady,
} from "@openducktor/contracts";
import { readFile } from "node:fs/promises";
import { type RuntimeCallerResolver, readRuntimeCaller } from "./runtime-caller";
import { OdtHostBridgeClient } from "./host-bridge-client";
import { normalizeOptionalInput, resolveMcpBridgeDiscoveryPath } from "./path-utils";
import { currentServerProcess, type McpServerProcess } from "./server-process";
import { z } from "zod";

const FORBID_WORKSPACE_ID_INPUT_ENV = "ODT_FORBID_WORKSPACE_ID_INPUT";
const HOST_TOKEN_ENV = "ODT_HOST_TOKEN";
const HOST_TOKEN_FILE_ENV = "ODT_HOST_TOKEN_FILE";
const missingDiscoveryFileErrorSchema = z.object({ code: z.literal("ENOENT") });

class ConfiguredWorkspaceNotFoundError extends Error {}

export type OdtStoreOptions = {
  workspaceId?: string;
  hostUrl: string;
  /** The states that are not terminal in the host workflows, from the ready reply. */
  activeStatuses: readonly string[];
  hostToken?: string;
  forbidWorkspaceIdInput?: boolean;
  /** Set only when an OpenDucktor runtime started this process. */
  resolveCaller?: RuntimeCallerResolver;
  /** The optional tool groups of the host. Only a managed runtime gets them. */
  toolSupport?: OdtToolSupport;
};

export type OdtStoreContext = {
  workspaceId?: string;
  hostUrl?: string;
  hostToken?: string;
  forbidWorkspaceIdInput?: boolean;
};

type DiscoveredHostConnection = {
  hostUrl: string;
  hostToken: string;
  ready: OdtHostBridgeReady;
};

const validateExplicitHostUrl = async (
  { fetchImpl }: McpServerProcess,
  hostUrl: string,
  workspaceId?: string,
  hostToken?: string,
): Promise<OdtHostBridgeReady> => {
  try {
    new URL(hostUrl);
  } catch {
    throw new Error(`Invalid ODT_HOST_URL for OpenDucktor MCP: ${hostUrl}`);
  }

  const client = new OdtHostBridgeClient({ baseUrl: hostUrl, appToken: hostToken }, { fetchImpl });
  return validateHostConnection(client, workspaceId);
};

const readBooleanEnv = (env: McpServerProcess["env"], name: string): boolean | undefined => {
  const value = normalizeOptionalInput(env[name]);
  if (value === undefined) {
    return undefined;
  }
  const normalized = value.toLowerCase();
  if (normalized === "true" || normalized === "1") {
    return true;
  }
  if (normalized === "false" || normalized === "0") {
    return false;
  }
  throw new Error(`${name} must be true, false, 1, or 0.`);
};

const readHostTokenFromFile = async (tokenFile: string): Promise<string | undefined> => {
  try {
    return normalizeOptionalInput(await readFile(tokenFile, "utf8"));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed reading ${HOST_TOKEN_FILE_ENV} for OpenDucktor MCP: ${reason}`);
  }
};

const validateConfiguredWorkspace = async (
  client: OdtHostBridgeClient,
  workspaceId: string,
): Promise<void> => {
  const workspaces = await client.listWorkspaces();
  if (workspaces.workspaces.some((workspace) => workspace.workspaceId === workspaceId)) {
    return;
  }

  throw new ConfiguredWorkspaceNotFoundError(
    `Configured default workspace '${workspaceId}' was not found on the running OpenDucktor host. Start @openducktor/mcp with a valid --workspace-id or omit it and provide workspaceId per tool call.`,
  );
};

const validateHostConnection = async (
  client: OdtHostBridgeClient,
  workspaceId?: string,
): Promise<OdtHostBridgeReady> => {
  if (!workspaceId) {
    return client.ready();
  }

  const [readinessResult, workspaceResult] = await Promise.allSettled([
    client.ready(),
    validateConfiguredWorkspace(client, workspaceId),
  ]);
  if (readinessResult.status === "rejected") {
    throw readinessResult.reason;
  }
  if (workspaceResult.status === "rejected") {
    throw workspaceResult.reason;
  }
  return readinessResult.value;
};

const parseDiscoveryFile = (
  payload: string,
  discoveryPath: string,
): Omit<DiscoveredHostConnection, "ready"> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Failed parsing the OpenDucktor MCP discovery file at ${discoveryPath}: ${reason}`,
    );
  }

  const result = mcpBridgeDiscoveryFileSchema.safeParse(parsed);
  if (!result.success) {
    const field = result.error.issues[0]?.path[0];
    if (field === "hostUrl") {
      throw new Error(
        `Invalid OpenDucktor MCP discovery file at ${discoveryPath}: hostUrl must be a non-empty string.`,
      );
    }
    if (field === "hostToken") {
      throw new Error(
        `Invalid OpenDucktor MCP discovery file at ${discoveryPath}: hostToken must be a non-empty string.`,
      );
    }
    if (field === "pid") {
      throw new Error(
        `Invalid OpenDucktor MCP discovery file at ${discoveryPath}: pid must be a positive integer.`,
      );
    }
    throw new Error(
      `Invalid OpenDucktor MCP discovery file at ${discoveryPath}: expected a JSON object.`,
    );
  }

  return {
    hostToken: result.data.hostToken.trim(),
    hostUrl: result.data.hostUrl.trim(),
  };
};

const discoverHostConnection = async (
  { env, fetchImpl }: McpServerProcess,
  workspaceId?: string,
  hostToken?: string,
): Promise<DiscoveredHostConnection> => {
  const discoveryPath = resolveMcpBridgeDiscoveryPath(env);

  let discoveryPayload: string;
  try {
    discoveryPayload = await readFile(discoveryPath, "utf8");
  } catch (error) {
    if (missingDiscoveryFileErrorSchema.safeParse(error).success) {
      throw new Error(
        `No running OpenDucktor host was discovered. Checked ${discoveryPath}. Start the OpenDucktor desktop app or provide ODT_HOST_URL to override discovery.`,
      );
    }

    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Failed reading the OpenDucktor MCP discovery file at ${discoveryPath}: ${reason}`,
    );
  }

  const discovered = parseDiscoveryFile(discoveryPayload, discoveryPath);
  const candidateHostToken = hostToken ?? discovered.hostToken;
  const client = new OdtHostBridgeClient(
    { baseUrl: discovered.hostUrl, appToken: candidateHostToken },
    { fetchImpl },
  );
  try {
    return {
      hostToken: candidateHostToken,
      hostUrl: discovered.hostUrl,
      ready: await validateHostConnection(client, workspaceId),
    };
  } catch (error) {
    if (error instanceof ConfiguredWorkspaceNotFoundError) {
      throw error;
    }
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `No healthy OpenDucktor host was discovered. Checked ${discoveryPath}. ${discovered.hostUrl}: ${reason} Provide ODT_HOST_URL to override discovery.`,
    );
  }
};

const readDirectHostToken = (
  context: Pick<OdtStoreContext, "hostToken">,
  env: McpServerProcess["env"],
): string | undefined =>
  normalizeOptionalInput(context.hostToken) ?? normalizeOptionalInput(env[HOST_TOKEN_ENV]);

export const readConfiguredWorkspaceId = (
  context: Pick<OdtStoreContext, "workspaceId">,
  env: McpServerProcess["env"],
): string | undefined =>
  normalizeOptionalInput(context.workspaceId) ?? normalizeOptionalInput(env.ODT_WORKSPACE_ID);

export const readConfiguredHostUrl = (
  context: Pick<OdtStoreContext, "hostUrl">,
  env: McpServerProcess["env"],
): string | undefined =>
  normalizeOptionalInput(context.hostUrl) ?? normalizeOptionalInput(env.ODT_HOST_URL);

/** The host token from the context, `ODT_HOST_TOKEN`, or the file of `ODT_HOST_TOKEN_FILE`. */
export const readConfiguredHostToken = async (
  context: Pick<OdtStoreContext, "hostToken">,
  env: McpServerProcess["env"],
): Promise<string | undefined> => {
  const hostTokenFile = normalizeOptionalInput(env[HOST_TOKEN_FILE_ENV]);
  return (
    readDirectHostToken(context, env) ??
    (hostTokenFile ? await readHostTokenFromFile(hostTokenFile) : undefined)
  );
};

export const resolveStoreContext = async (
  context: OdtStoreContext,
  serverProcess: McpServerProcess = currentServerProcess(),
): Promise<OdtStoreOptions> => {
  const { env } = serverProcess;
  const workspaceId = readConfiguredWorkspaceId(context, env);
  const forbidWorkspaceIdInput =
    context.forbidWorkspaceIdInput ?? readBooleanEnv(env, FORBID_WORKSPACE_ID_INPUT_ENV);
  const resolveCaller = readRuntimeCaller(env)?.resolveCaller;

  const explicitHostUrl = readConfiguredHostUrl(context, env);
  const hostTokenFile = normalizeOptionalInput(env[HOST_TOKEN_FILE_ENV]);
  // Without a token file, the bridge requests start before this function first waits.
  let resolvedHostToken =
    readDirectHostToken(context, env) ??
    (hostTokenFile ? await readHostTokenFromFile(hostTokenFile) : undefined);
  let hostUrl: string;
  let ready: OdtHostBridgeReady;
  if (explicitHostUrl && serverProcess.skipsHostChecks) {
    hostUrl = explicitHostUrl;
    ready = {
      bridgeVersion: ODT_MCP_BRIDGE_VERSION,
      toolNames: [...ODT_MCP_TOOL_NAMES],
      activeStatuses: [],
    };
  } else if (explicitHostUrl) {
    hostUrl = explicitHostUrl;
    ready = await validateExplicitHostUrl(
      serverProcess,
      explicitHostUrl,
      workspaceId,
      resolvedHostToken,
    );
  } else {
    const discovered = await discoverHostConnection(serverProcess, workspaceId, resolvedHostToken);
    hostUrl = discovered.hostUrl;
    resolvedHostToken = discovered.hostToken;
    ready = discovered.ready;
  }
  return {
    hostUrl,
    activeStatuses: ready.activeStatuses,
    ...(workspaceId && { workspaceId }),
    ...(resolvedHostToken && { hostToken: resolvedHostToken }),
    ...(forbidWorkspaceIdInput !== undefined && { forbidWorkspaceIdInput }),
    ...(resolveCaller && {
      resolveCaller,
      toolSupport: {
        subagents: ready.toolNames.some(isOdtSubagentToolName),
        routines: ready.toolNames.some(isOdtRoutineToolName),
      },
    }),
  };
};
