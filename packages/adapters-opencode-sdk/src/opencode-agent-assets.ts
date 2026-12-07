import type { McpServer, OpenCodeClient } from "@opencode/client";
import type { OpenCodeRequester } from "./opencode-client";

export type OpenCodeAssetAgent = {
  readonly id: string;
  readonly description: string | null;
  readonly mode: "subagent" | "primary" | "all";
  readonly hidden: boolean;
};

export type OpenCodeAssetSkill = {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly path: string;
};

export type OpenCodeAssetMcpServer = {
  readonly name: string;
  readonly status: McpServer["status"];
  readonly integrationId: string | null;
};

export type OpenCodePolicyRule = {
  readonly action: string;
  readonly resource: string;
  readonly effect: string;
};

export type OpenCodeConfigSource =
  | {
      readonly kind: "document";
      readonly path: string | null;
      readonly servers: ReadonlyArray<{ readonly name: string; readonly disabled: boolean }>;
      /**
       * The policy rules of the document in the order that OpenCode applies them in one document:
       * `experimental.policies` before the top-level `policies`.
       */
      readonly policies: ReadonlyArray<OpenCodePolicyRule>;
    }
  | { readonly kind: "directory"; readonly path: string };

type OpenCodeMcpSignInResult =
  | { readonly outcome: "completed" }
  | { readonly outcome: "failed"; readonly message: string };

type OpenCodeMcpSignIn = {
  readonly authorizationUrl: string;
  readonly completion: Promise<OpenCodeMcpSignInResult>;
};

export type OpenCodeAgentAssets = {
  listAgents(directory: string): Promise<OpenCodeAssetAgent[]>;
  listSkills(directory: string): Promise<OpenCodeAssetSkill[]>;
  /** The config sources of a directory, in the order that OpenCode loads them. */
  listConfigSources(directory: string): Promise<OpenCodeConfigSource[]>;
  readMcpServers(directory: string, deadline: number): Promise<OpenCodeAssetMcpServer[]>;
  startMcpSignIn(directory: string, serverName: string): Promise<OpenCodeMcpSignIn>;
};

const signInFailure = (native: string) =>
  /cancel|denied|declin/i.test(native)
    ? "The sign-in was cancelled or denied. Sign in again."
    : /expire|timed? ?out/i.test(native)
      ? "The sign-in expired. Sign in again."
      : "The sign-in failed. The OpenCode log has the full error. Sign in again.";

class SignInRefusal extends Error {}

const STATUS_READ_INTERVAL_MS = 500;

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });

/**
 * Subscribes to the MCP status events of the shared native event stream and resolves after
 * OpenCode confirms the subscription, so no event after this point is lost.
 */
const subscribeMcpStatus = async (client: OpenCodeClient, signal: AbortSignal) => {
  const iterator = client.event
    .subscribe({ types: ["mcp.status.changed"], signal })
    [Symbol.asyncIterator]();
  for (;;) {
    const first = await iterator.next();
    if (first.done) throw new Error("The OpenCode event stream closed.");
    if (first.value.type === "server.connected") return iterator;
  }
};

const nextEvent = async <Value>(
  iterator: AsyncIterator<Value>,
  deadline: number,
): Promise<Value | "timeout" | "closed"> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), Math.max(0, deadline - Date.now()));
  });
  try {
    const result = await Promise.race([iterator.next(), timeout]);
    if (result === "timeout") return result;
    return result.done ? "closed" : result.value;
  } finally {
    clearTimeout(timer);
  }
};

const location = (directory: string) => ({ location: { directory } });

const linkedAbort = (runtimeSignal: AbortSignal) => {
  const abort = new AbortController();
  const stop = () => abort.abort();
  runtimeSignal.addEventListener("abort", stop, { once: true });
  return {
    signal: abort.signal,
    stop,
    release: () => {
      runtimeSignal.removeEventListener("abort", stop);
      abort.abort();
    },
  };
};

export const createOpenCodeAgentAssets = (
  requester: OpenCodeRequester,
  runtimeSignal: AbortSignal,
): OpenCodeAgentAssets => {
  const { client } = requester;
  const identity = (directory: string) => ({ repoPath: directory, workingDirectory: directory });
  const readiness = new Map<string, Promise<unknown>>();
  const ready = (directory: string) => {
    const running = readiness.get(directory);
    if (running) return running;
    const started = client.model
      .list(location(directory))
      .finally(() => readiness.delete(directory));
    readiness.set(directory, started);
    return started;
  };
  const readMcp = async (directory: string) =>
    (await client.mcp.list(location(directory))).data.map((server): OpenCodeAssetMcpServer => ({
      name: server.name,
      status: server.status,
      integrationId: server.integrationID ?? null,
    }));

  return {
    listAgents: (directory) =>
      requester.request(identity(directory), "list agents", async () => {
        await ready(directory);
        return (await client.agent.list(location(directory))).data.map((agent) => ({
          id: agent.id,
          description: agent.description ?? null,
          mode: agent.mode,
          hidden: agent.hidden,
        }));
      }),
    listSkills: (directory) =>
      requester.request(identity(directory), "list skills", async () => {
        await ready(directory);
        return (await client.skill.list(location(directory))).data.map((skill) => ({
          id: skill.id,
          name: skill.name,
          description: skill.description ?? null,
          path: skill.path,
        }));
      }),
    listConfigSources: (directory) =>
      requester.request(identity(directory), "read config", async () =>
        (await client.config.get(location(directory))).map((entry): OpenCodeConfigSource =>
          entry.type === "document"
            ? {
                kind: "document",
                path: entry.path ?? null,
                servers: Object.entries(entry.info.mcp?.servers ?? {}).map(([name, server]) => ({
                  name,
                  disabled: server.disabled === true,
                })),
                policies: [
                  ...(entry.info.experimental?.policies ?? []),
                  ...(entry.info.policies ?? []),
                ].map(({ action, resource, effect }) => ({ action, resource, effect })),
              }
            : { kind: "directory", path: entry.path },
        ),
      ),
    readMcpServers: (directory, deadline) =>
      requester.request(identity(directory), "read MCP servers", async () => {
        const abort = linkedAbort(runtimeSignal);
        try {
          const events = await subscribeMcpStatus(client, abort.signal);
          let servers = await readMcp(directory);
          while (servers.some((server) => server.status.status === "pending")) {
            const event = await nextEvent(events, deadline);
            if (event === "timeout" || event === "closed") break;
            servers = await readMcp(directory);
          }
          return servers;
        } finally {
          abort.release();
        }
      }),
    startMcpSignIn: (directory, serverName) =>
      requester.request(identity(directory), "start the MCP sign-in", async () => {
        try {
          const server = (await readMcp(directory)).find((item) => item.name === serverName);
          if (!server) throw new SignInRefusal(`OpenCode has no MCP server named ${serverName}.`);
          if (!server.integrationId) {
            throw new SignInRefusal(
              `OpenCode reports no sign-in for ${serverName}. Run \`opencode mcp auth ${serverName}\` in a terminal.`,
            );
          }
          const integrationID = server.integrationId;
          const integration = (await client.integration.list(location(directory))).data.find(
            (item) => item.id === integrationID,
          );
          const method = integration?.methods.find((item) => item.type === "oauth");
          if (!method || method.type !== "oauth") {
            throw new SignInRefusal(
              `OpenCode has no OAuth sign-in for ${serverName}. Run \`opencode mcp auth ${serverName}\` in a terminal.`,
            );
          }
          const abort = linkedAbort(runtimeSignal);
          try {
            const attempt = (
              await client.integration.oauth.connect({
                ...location(directory),
                integrationID,
                methodID: method.id,
              })
            ).data;
            if (attempt.mode === "code") {
              await client.integration.oauth
                .cancel({ ...location(directory), integrationID, attemptID: attempt.attemptID })
                .catch(() => undefined);
              throw new SignInRefusal(
                `OpenCode needs a pasted code to sign in to ${serverName}. Run \`opencode mcp auth ${serverName}\` in a terminal.`,
              );
            }
            const deadline = setTimeout(abort.stop, Math.max(0, attempt.time.expires - Date.now()));
            const readStatus = async (): Promise<OpenCodeMcpSignInResult | null> => {
              const status = (
                await client.integration.oauth.status(
                  { ...location(directory), integrationID, attemptID: attempt.attemptID },
                  { signal: abort.signal },
                )
              ).data;
              if (status.status === "complete") return { outcome: "completed" };
              if (status.status === "failed")
                return { outcome: "failed", message: signInFailure(status.message) };
              if (status.status === "expired") {
                return { outcome: "failed", message: "The sign-in expired. Sign in again." };
              }
              return null;
            };
            const ended = (): OpenCodeMcpSignInResult => ({
              outcome: "failed",
              message: runtimeSignal.aborted
                ? "OpenCode stopped before the sign-in ended."
                : "The sign-in expired. Sign in again.",
            });
            const completion = (async (): Promise<OpenCodeMcpSignInResult> => {
              try {
                // OpenCode 2.4 sends no event when an attempt fails or expires, and it marks an
                // attempt complete only after its `integration.updated` event. So the native UI
                // reads the status of the attempt while it is pending. One read runs at a time.
                for (;;) {
                  const result = await readStatus();
                  if (result) return result;
                  await pause(STATUS_READ_INTERVAL_MS, abort.signal);
                  if (abort.signal.aborted) return ended();
                }
              } catch {
                if (abort.signal.aborted) return ended();
                return {
                  outcome: "failed",
                  message:
                    "OpenDucktor could not read the sign-in status from OpenCode. Sign in again.",
                };
              } finally {
                clearTimeout(deadline);
                abort.release();
              }
            })();
            return { authorizationUrl: attempt.url, completion };
          } catch (cause) {
            abort.release();
            throw cause;
          }
        } catch (cause) {
          if (cause instanceof SignInRefusal) throw cause;
          throw new Error(
            `OpenCode could not start the sign-in for ${serverName}. Check the server settings, then sign in again.`,
            { cause },
          );
        }
      }),
  };
};
