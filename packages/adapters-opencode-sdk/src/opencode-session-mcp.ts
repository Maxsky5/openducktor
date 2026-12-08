import type { OpenCodeClient, SessionInfo } from "@opencode/client";
import {
  type AgentAssetMcpConnectionState,
  isManagedOdtMcpServerName,
  type SessionLiveMcpServer,
  type SessionLiveMcpServersResponse,
  type SessionMcpNotice,
} from "@openducktor/contracts";
import type { SessionRef, StartAgentSessionInput } from "@openducktor/core";
import type { OperationIdentity } from "./opencode-client";
import {
  computeOpenCodeSessionMcpDenyRules,
  installOpenCodePolicy,
  isOpenCodeMcpHiddenByPermissions,
} from "./opencode-permissions";
import type { OpenCodeControlHooks, OpenCodeSessionBinding } from "./opencode-sdk-adapter";
import type { OpencodeSdkAdapterOptions } from "./types";

export type OpenCodeSessionMcpContext = {
  readonly client: OpenCodeClient;
  readonly bindings: ReadonlyMap<string, OpenCodeSessionBinding>;
  readonly hooks: Pick<
    OpenCodeControlHooks,
    "activateMcp" | "releaseMcpActivations" | "protectedMcpServersForDirectory"
  >;
  readonly resolveWorkflowRolePolicy: OpencodeSdkAdapterOptions["resolveWorkflowRolePolicy"];
  readonly policySessionId: (detail: SessionInfo) => string;
  readonly readSession: (ref: SessionRef, operation: string) => Promise<SessionInfo>;
};

async function isolateSiblingSessionsForMcp(
  context: OpenCodeSessionMcpContext,
  input: {
    readonly directory: string;
    readonly activatingSessionId: string;
    readonly protectedServers: ReadonlyArray<string>;
  },
): Promise<boolean> {
  const siblings = [...context.bindings.values()].filter(
    (binding) =>
      binding.ref.workingDirectory === input.directory &&
      binding.detail.id !== input.activatingSessionId,
  );
  if (siblings.length === 0) return false;
  await Promise.all(
    siblings.map(async (sibling) => {
      const rootBinding = sibling.detail.parentID
        ? context.bindings.get(context.policySessionId(sibling.detail))
        : sibling;
      const siblingOverrides = rootBinding?.mcpOverrides ?? sibling.mcpOverrides ?? [];
      const mcpDenyRules = computeOpenCodeSessionMcpDenyRules(
        input.protectedServers,
        siblingOverrides,
      );
      const latestDetail = await context.readSession(
        sibling.ref,
        "isolate sibling session MCP servers",
      );
      await installOpenCodePolicy({
        client: context.client,
        detail: latestDetail,
        scope: sibling.scope,
        policySessionId: context.policySessionId(latestDetail),
        repoPath: sibling.ref.repoPath,
        resolveWorkflowRolePolicy: context.resolveWorkflowRolePolicy,
        mcpDenyRules,
      });
      sibling.detail = latestDetail;
    }),
  );
  return true;
}

async function reconcileSiblingSessionMcp(
  context: OpenCodeSessionMcpContext,
  input: { readonly directory: string; readonly excludingSessionId: string },
): Promise<void> {
  const survivingProtected = context.hooks.protectedMcpServersForDirectory?.(input.directory) ?? [];
  await isolateSiblingSessionsForMcp(context, {
    directory: input.directory,
    activatingSessionId: input.excludingSessionId,
    protectedServers: survivingProtected,
  });
}

export async function rollbackOpenCodeSessionMcpSetup(
  context: OpenCodeSessionMcpContext,
  input: {
    readonly sessionId: string;
    readonly directory: string;
    readonly touchedSiblings: boolean;
  },
): Promise<void> {
  await context.hooks.releaseMcpActivations?.([input.sessionId]).catch(() => undefined);
  if (input.touchedSiblings) {
    await reconcileSiblingSessionMcp(context, {
      directory: input.directory,
      excludingSessionId: input.sessionId,
    }).catch(() => undefined);
  }
}

export async function prepareOpenCodeSessionMcp(
  context: OpenCodeSessionMcpContext,
  input: {
    readonly sessionId: string;
    readonly directory: string;
    readonly mcpPlan?: StartAgentSessionInput["mcpPlan"];
    readonly identity: OperationIdentity;
  },
) {
  const overrides = (input.mcpPlan?.overrides ?? []).filter(
    (override) => !isManagedOdtMcpServerName(override.name),
  );
  const protectedServers = context.hooks.protectedMcpServersForDirectory?.(input.directory) ?? [];
  if (overrides.length === 0 && protectedServers.length === 0) {
    return { mcpDenyRules: [], mcpNotices: [], effectiveOverrides: [], touchedSiblings: false };
  }
  const onRuntimeFailure = input.mcpPlan?.onRuntimeFailure ?? "notice";
  const mcpNotices: SessionMcpNotice[] = [];
  const optedIn = overrides.filter((override) => override.enabled).map((override) => override.name);

  let isolatedOptIns = optedIn;
  let touchedSiblings = false;
  if (optedIn.length > 0) {
    try {
      touchedSiblings = await isolateSiblingSessionsForMcp(context, {
        directory: input.directory,
        activatingSessionId: input.sessionId,
        protectedServers: [...new Set([...protectedServers, ...optedIn])],
      });
    } catch (cause) {
      await reconcileSiblingSessionMcp(context, {
        directory: input.directory,
        excludingSessionId: input.sessionId,
      }).catch(() => undefined);
      if (onRuntimeFailure === "fail") throw cause;
      const reason = cause instanceof Error ? cause.message : String(cause);
      for (const serverName of optedIn) {
        mcpNotices.push({
          serverName,
          reason: `Could not isolate sibling sessions before connecting ${serverName}: ${reason}`,
        });
      }
      isolatedOptIns = [];
    }
  }

  let activationNotices: SessionMcpNotice[] = [];
  if (isolatedOptIns.length > 0 && context.hooks.activateMcp) {
    try {
      activationNotices = await context.hooks.activateMcp({
        sessionId: input.sessionId,
        directory: input.directory,
        servers: isolatedOptIns,
        onRuntimeFailure,
        identity: input.identity,
      });
    } catch (cause) {
      await rollbackOpenCodeSessionMcpSetup(context, {
        sessionId: input.sessionId,
        directory: input.directory,
        touchedSiblings,
      });
      throw cause;
    }
  }
  mcpNotices.push(...activationNotices);

  const failedOptIns = new Set(mcpNotices.map((notice) => notice.serverName));
  if (touchedSiblings && activationNotices.length > 0) {
    await reconcileSiblingSessionMcp(context, {
      directory: input.directory,
      excludingSessionId: input.sessionId,
    }).catch(() => undefined);
  }
  const effectiveOverrides = overrides.filter(
    (override) => !(override.enabled && failedOptIns.has(override.name)),
  );
  const activeProtected =
    context.hooks.protectedMcpServersForDirectory?.(input.directory) ?? protectedServers;
  const mcpDenyRules = computeOpenCodeSessionMcpDenyRules(activeProtected, effectiveOverrides);
  return { mcpDenyRules, mcpNotices, effectiveOverrides, touchedSiblings };
}

export type PreparedOpenCodeSessionMcp = Awaited<ReturnType<typeof prepareOpenCodeSessionMcp>>;

export async function withPreparedOpenCodeSessionMcp<T>(
  context: OpenCodeSessionMcpContext,
  input: {
    readonly sessionId: string;
    readonly directory: string;
    readonly mcpPlan?: StartAgentSessionInput["mcpPlan"];
    readonly identity: OperationIdentity;
  },
  run: (prepared: PreparedOpenCodeSessionMcp) => Promise<T>,
): Promise<T> {
  const prepared = await prepareOpenCodeSessionMcp(context, input);
  try {
    return await run(prepared);
  } catch (cause) {
    await rollbackOpenCodeSessionMcpSetup(context, {
      sessionId: input.sessionId,
      directory: input.directory,
      touchedSiblings: prepared.touchedSiblings,
    });
    throw cause;
  }
}

export type OpenCodeNativeMcpStatus =
  | { readonly status: "connected" | "pending" | "disabled" }
  | { readonly status: "failed" | "needs_auth"; readonly error?: string | null | undefined };

export type MappedOpenCodeMcpStatus = {
  readonly state: AgentAssetMcpConnectionState;
  readonly error: string | null;
};

export function mapOpenCodeMcpStatus(status: OpenCodeNativeMcpStatus): MappedOpenCodeMcpStatus {
  switch (status.status) {
    case "connected":
      return { state: "connected", error: null };
    case "pending":
      return { state: "connecting", error: null };
    case "disabled":
      return { state: "disabled", error: null };
    case "failed":
      return { state: "failed", error: status.error || null };
    case "needs_auth":
      return { state: "needs_sign_in", error: status.error || null };
  }
}

export async function readOpenCodeLiveMcpServers(
  context: Pick<OpenCodeSessionMcpContext, "client" | "readSession">,
  input: SessionRef,
): Promise<Extract<SessionLiveMcpServersResponse, { availability: "live" }>> {
  const [detail, mcpList] = await Promise.all([
    context.readSession(input, "read session MCP servers"),
    context.client.mcp.list({ location: { directory: input.workingDirectory } }),
  ]);
  const permissions = detail.permissions ?? [];
  const servers: SessionLiveMcpServer[] = mcpList.data
    .filter((server) => !isManagedOdtMcpServerName(server.name))
    .map((server): SessionLiveMcpServer => {
      const hiddenForSession = isOpenCodeMcpHiddenByPermissions(server.name, permissions);
      return { name: server.name, ...mapOpenCodeMcpStatus(server.status), hiddenForSession };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
  return {
    availability: "live",
    note: null,
    servers,
  };
}
