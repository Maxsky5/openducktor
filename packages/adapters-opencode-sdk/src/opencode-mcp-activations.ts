import type { OpenCodeClient } from "@opencode/client";
import type { SessionMcpNotice } from "@openducktor/contracts";
import { operationError, type OperationIdentity } from "./opencode-client";
import { createChangeWaiter } from "./opencode-mcp-bridge";

const MCP_ACTIVATION_TIMEOUT_MS = 30_000;

type FolderServerActivation = {
  readonly directory: string;
  readonly server: string;
  readonly sessions: Set<string>;
  active: boolean;
  tail: Promise<void>;
};

const activationKey = (directory: string, server: string) => `${directory}\u0000${server}`;

export type OpenCodeMcpActivationClient = {
  readonly mcp: Pick<OpenCodeClient["mcp"], "list">;
  readonly experimental: {
    readonly mcp: Pick<OpenCodeClient["experimental"]["mcp"], "connect" | "disconnect">;
  };
};

/**
 * Tracks per-folder in-memory activations of `disabled: true` OpenCode MCP servers across
 * OpenDucktor sessions. First opted-in session calls `experimental.mcp.connect`; location shutdown
 * clears `active` so the next turn restores it; releasing the last opted-in session disconnects it.
 */
export const createOpenCodeMcpActivations = ({
  client,
  runtimeIdentity,
  isClosed,
}: {
  readonly client: () => OpenCodeMcpActivationClient;
  readonly runtimeIdentity: OperationIdentity;
  readonly isClosed: () => boolean;
}) => {
  const activations = new Map<string, FolderServerActivation>();
  const bySession = new Map<
    string,
    { readonly directory: string; readonly servers: Set<string> }
  >();
  const waiter = createChangeWaiter(MCP_ACTIVATION_TIMEOUT_MS);

  const getOrCreate = (directory: string, server: string): FolderServerActivation => {
    const key = activationKey(directory, server);
    let entry = activations.get(key);
    if (!entry) {
      entry = { directory, server, sessions: new Set(), active: false, tail: Promise.resolve() };
      activations.set(key, entry);
    }
    return entry;
  };

  const serialize = (entry: FolderServerActivation, run: () => Promise<void>): Promise<void> => {
    const next = entry.tail.then(run, run);
    entry.tail = next.catch(() => undefined);
    return next;
  };

  const connectEntry = (
    entry: FolderServerActivation,
    identity: OperationIdentity,
  ): Promise<void> =>
    serialize(entry, async () => {
      if (entry.active) return;
      const location = { directory: entry.directory };
      let issuedConnect = false;
      while (!isClosed()) {
        const seen = waiter.version();
        const list = await client().mcp.list({ location });
        const found = list.data.find((item) => item.name === entry.server);
        if (!found) {
          throw operationError(
            identity,
            `connect MCP server '${entry.server}'`,
            "policy_failed",
            `MCP server '${entry.server}' is not available in ${entry.directory}.`,
            "Check the OpenCode MCP configuration and retry.",
          );
        }
        if (found.status.status === "connected") {
          entry.active = true;
          return;
        }
        if (found.status.status === "needs_auth") {
          const detail = found.status.error ? ` (${found.status.error})` : "";
          throw operationError(
            identity,
            `connect MCP server '${entry.server}'`,
            "policy_failed",
            `MCP server '${entry.server}' requires sign-in${detail}.`,
            `Sign in to '${entry.server}' from Agent assets or run \`opencode mcp auth ${entry.server}\`, then retry.`,
          );
        }
        if (found.status.status === "failed") {
          throw operationError(
            identity,
            `connect MCP server '${entry.server}'`,
            "policy_failed",
            `MCP server '${entry.server}' failed to connect: ${found.status.error || "unknown error"}.`,
            "Inspect the MCP server configuration and runtime logs, then retry.",
          );
        }
        if (found.status.status === "disabled") {
          if (issuedConnect) {
            throw operationError(
              identity,
              `connect MCP server '${entry.server}'`,
              "policy_failed",
              `MCP server '${entry.server}' stayed disabled after connect.`,
              "Check the OpenCode MCP configuration and policies, then retry.",
            );
          }
          issuedConnect = true;
          await client().experimental.mcp.connect({ server: entry.server, location });
          continue;
        }
        await waiter.wait(seen, () =>
          operationError(
            identity,
            `connect MCP server '${entry.server}'`,
            "runtime_unavailable",
            `MCP server '${entry.server}' remained pending for too long.`,
            "Check the server configuration or sign-in status, then retry.",
          ),
        );
      }
      throw operationError(
        runtimeIdentity,
        `connect MCP server '${entry.server}'`,
        "runtime_unavailable",
        "The owned OpenCode runtime connection closed.",
      );
    });

  const disconnectIfUnused = (entry: FolderServerActivation): Promise<void> =>
    serialize(entry, async () => {
      if (entry.sessions.size > 0) return;
      const key = activationKey(entry.directory, entry.server);
      if (entry.active && !isClosed()) {
        try {
          await client().experimental.mcp.disconnect({
            server: entry.server,
            location: { directory: entry.directory },
          });
        } catch (cause) {
          const detail = cause instanceof Error ? cause.message : String(cause);
          throw operationError(
            runtimeIdentity,
            `disconnect MCP server '${entry.server}'`,
            "runtime_unavailable",
            `Could not disconnect MCP server '${entry.server}' in '${entry.directory}': ${detail}`,
            "The server remains isolated for other sessions until it disconnects or the runtime restarts.",
          );
        }
      }
      entry.active = false;
      if (entry.sessions.size === 0 && activations.get(key) === entry) activations.delete(key);
    });

  const releaseSessions = async (sessionIds: ReadonlyArray<string>): Promise<void> => {
    const affected: FolderServerActivation[] = [];
    for (const sessionId of sessionIds) {
      const record = bySession.get(sessionId);
      if (!record) continue;
      bySession.delete(sessionId);
      for (const server of record.servers) {
        const entry = activations.get(activationKey(record.directory, server));
        if (!entry) continue;
        entry.sessions.delete(sessionId);
        if (entry.sessions.size === 0) affected.push(entry);
      }
    }
    const outcomes = await Promise.allSettled(affected.map(disconnectIfUnused));
    const failures = outcomes.filter(
      (outcome): outcome is PromiseRejectedResult => outcome.status === "rejected",
    );
    if (failures.length === 1) throw failures[0]!.reason;
    if (failures.length > 1) {
      const reasons = failures
        .map((failure) =>
          failure.reason instanceof Error ? failure.reason.message : String(failure.reason),
        )
        .join("; ");
      throw operationError(
        runtimeIdentity,
        "disconnect unused MCP servers",
        "runtime_unavailable",
        `Could not disconnect ${failures.length} MCP servers: ${reasons}`,
        "Those servers remain isolated for other sessions until they disconnect or the runtime restarts.",
      );
    }
  };

  const activate = async (input: {
    readonly sessionId: string;
    readonly directory: string;
    readonly servers: ReadonlyArray<string>;
    readonly onRuntimeFailure: "fail" | "notice";
    readonly identity: OperationIdentity;
  }): Promise<SessionMcpNotice[]> => {
    const unique = [...new Set(input.servers)];
    if (unique.length === 0) return [];
    let sessionRecord = bySession.get(input.sessionId);
    if (!sessionRecord) {
      sessionRecord = { directory: input.directory, servers: new Set() };
      bySession.set(input.sessionId, sessionRecord);
    }
    const entries = unique.map((server) => {
      const entry = getOrCreate(input.directory, server);
      entry.sessions.add(input.sessionId);
      sessionRecord.servers.add(server);
      return { server, entry };
    });

    const settled = await Promise.allSettled(
      entries.map(({ entry }) => connectEntry(entry, input.identity)),
    );
    const notices: SessionMcpNotice[] = [];
    const firstRejection = settled.find(
      (outcome): outcome is PromiseRejectedResult => outcome.status === "rejected",
    );
    let activatedCount = 0;

    for (let index = 0; index < entries.length; index += 1) {
      const { server, entry } = entries[index]!;
      const outcome = settled[index]!;
      if (outcome.status === "fulfilled") {
        activatedCount += 1;
        continue;
      }
      entry.sessions.delete(input.sessionId);
      sessionRecord.servers.delete(server);
      if (entry.sessions.size === 0 && !entry.active) {
        const key = activationKey(entry.directory, entry.server);
        if (activations.get(key) === entry) activations.delete(key);
      }
      notices.push({
        serverName: server,
        reason: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason),
      });
    }
    if (sessionRecord.servers.size === 0) bySession.delete(input.sessionId);
    if (firstRejection && input.onRuntimeFailure === "fail") {
      if (activatedCount > 0) await releaseSessions([input.sessionId]).catch(() => undefined);
      throw firstRejection.reason;
    }
    return notices;
  };

  const restoreForSession = async (
    sessionId: string,
    identity: OperationIdentity,
  ): Promise<void> => {
    const record = bySession.get(sessionId);
    if (!record) return;
    const pending = [...record.servers]
      .map((server) => activations.get(activationKey(record.directory, server)))
      .filter((entry): entry is FolderServerActivation => entry !== undefined && !entry.active);
    if (pending.length > 0) {
      await Promise.all(pending.map((entry) => connectEntry(entry, identity)));
    }
  };

  const protectedServersForDirectory = (directory: string): string[] =>
    [...activations.values()]
      .filter((entry) => entry.directory === directory && (entry.sessions.size > 0 || entry.active))
      .map((entry) => entry.server)
      .sort();

  return {
    activate,
    restoreForSession,
    releaseSessions,
    protectedServersForDirectory,
    statusChanged: waiter.wake,
    locationShutdown: (directory: string): void => {
      for (const [key, entry] of activations.entries()) {
        if (entry.directory !== directory) continue;
        entry.active = false;
        if (entry.sessions.size === 0) activations.delete(key);
      }
      waiter.wake();
    },
    close: (): void => {
      activations.clear();
      bySession.clear();
      waiter.wake();
    },
  };
};
