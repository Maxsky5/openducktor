import { expect, test } from "bun:test";
import { openWebSocket } from "@openducktor/host-client/remote/socket";
import { createFakeHostChannel } from "@openducktor/host-client/remote/test-support/host-channel";
import { createLocalHostConnection } from "./local-host-connection";

test("a result that this app cannot read names its command", async () => {
  const host = createFakeHostChannel({ invoke: () => ({ result: { ok: "true" } }) });
  const connection = createLocalHostConnection({
    prepare: async () => ({ url: "ws://127.0.0.1:1/channel", token: null }),
    openSocket: (_url, protocols, signal, onFrame, onClose) =>
      openWebSocket(host.createSocket, protocols, signal, onFrame, onClose),
  });
  const workspace = { workspaceId: "workspace-1", repoPath: "/repo" };
  await expect(connection.client.taskDelete(workspace, "task-1")).rejects.toThrow(
    "The host sent a task_delete result that this app cannot read.",
  );
  host.closeAll();
});
