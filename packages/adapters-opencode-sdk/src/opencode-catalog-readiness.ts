import type { OpenCodeClient } from "@opencode/client";
import type { OpenCodeRequester } from "./opencode-client";

const PLUGIN_LOAD_TIMEOUT_MS = 30_000;
const CATALOG_OPERATION = "load the runtime catalog";

async function pendingPluginDirectory(
  client: OpenCodeClient,
  directory: string,
  signal: AbortSignal,
) {
  const inventory = await client.plugin.list({ location: { directory } }, { signal });
  return inventory.data.length === 0 ? inventory.location.directory : undefined;
}

// A standalone preview has no live runtime event loop. The SDK queues plugin updates
// during the inventory read and releases the subscription when this loop returns.
export async function awaitPreviewPlugins(
  client: OpenCodeClient,
  directory: string,
  signal = AbortSignal.timeout(PLUGIN_LOAD_TIMEOUT_MS),
) {
  let pending: string | undefined;
  for await (const event of client.event.subscribe({ types: ["plugin.updated"], signal })) {
    if (event.type === "server.connected" && pending === undefined) {
      pending = await pendingPluginDirectory(client, directory, signal);
      if (pending === undefined) return;
    } else if (
      pending &&
      event.type === "plugin.updated" &&
      event.location?.directory === pending
    ) {
      return;
    }
  }
  signal.throwIfAborted();
  throw new Error("The OpenCode event stream closed before plugins loaded. Retry the model list.");
}

export const createOpenCodeCatalogReadiness = (
  requester: OpenCodeRequester,
  connectionSignal: AbortSignal,
) => {
  const { client } = requester;
  const listeners = new Set<(directory: string) => void>();

  return {
    awaitPlugins: (identity: {
      runnerId: string;
      workspaceId: string;
      workingDirectory: string;
    }): Promise<void> =>
      requester.request(identity, CATALOG_OPERATION, async () => {
        const deadline = AbortSignal.timeout(PLUGIN_LOAD_TIMEOUT_MS);
        const signal = AbortSignal.any([connectionSignal, deadline]);
        signal.throwIfAborted();
        const { promise: updateOrAbort, resolve: wake } = Promise.withResolvers<void>();
        const earlyUpdates = new Set<string>();
        let canonicalDirectory: string | undefined;
        const onUpdate = (directory: string) => {
          if (canonicalDirectory === undefined) earlyUpdates.add(directory);
          else if (directory === canonicalDirectory) wake();
        };
        const onAbort = () => wake();
        // OpenCode publishes plugin.updated after it commits the inventory. Observe the update
        // before listing, since activation can finish while the inventory request is in flight.
        listeners.add(onUpdate);
        signal.addEventListener("abort", onAbort, { once: true });
        try {
          canonicalDirectory = await pendingPluginDirectory(
            client,
            identity.workingDirectory,
            signal,
          );
          if (canonicalDirectory && !earlyUpdates.has(canonicalDirectory)) await updateOrAbort;
          signal.throwIfAborted();
        } catch (cause) {
          if (deadline.aborted && !connectionSignal.aborted)
            throw requester.operationError(
              identity,
              CATALOG_OPERATION,
              "runtime_unavailable",
              `OpenCode did not finish loading the checkout's plugins within ${PLUGIN_LOAD_TIMEOUT_MS / 1_000} seconds.`,
              "Check the OpenCode plugin settings and logs for this checkout, then retry.",
            );
          throw cause;
        } finally {
          signal.removeEventListener("abort", onAbort);
          listeners.delete(onUpdate);
        }
      }),
    pluginsChanged: (directory: string) => {
      for (const notify of listeners) notify(directory);
    },
  };
};
