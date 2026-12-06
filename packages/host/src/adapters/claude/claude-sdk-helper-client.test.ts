import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { pathEnvironmentKey } from "../../domain/runtimes/child-process-environment";
import { createClaudeSdkHelperClient } from "./claude-sdk-helper-client";

describe("createClaudeSdkHelperClient", () => {
  test("sanitizes host control env vars before spawning the helper worker", async () => {
    const capturedEnvs: NodeJS.ProcessEnv[] = [];
    const client = createClaudeSdkHelperClient({
      env: { CLAUDE_CONFIG_DIR: "/tmp/claude-work" },
      hostEnv: {
        PATH: "/usr/bin",
        HOME: "/Users/tester",
        ODT_HOST_TOKEN: "secret-host-token",
        ODT_RUNTIME_CALLER_BINDING_ID: "caller-binding-1",
        OPENDUCKTOR_CONTROL_TOKEN: "secret-control-token",
      },
      createWorker: (_url, options) => {
        capturedEnvs.push(options.env);
        const emitter = new EventEmitter();
        return {
          on: emitter.on.bind(emitter),
          postMessage: (request: { id: number }) => {
            queueMicrotask(() => {
              emitter.emit("message", { id: request.id, ok: true, result: [] });
            });
          },
          terminate: async () => 0,
        };
      },
    });

    try {
      const sessions = await client.listSessions({ dir: "/repo" });
      expect(sessions).toEqual([]);
      expect(capturedEnvs).toHaveLength(1);
      const capturedEnv = capturedEnvs[0];
      expect(capturedEnv?.CLAUDE_CONFIG_DIR).toBe("/tmp/claude-work");
      expect(capturedEnv?.[pathEnvironmentKey(capturedEnv, process.platform)]).toBe("/usr/bin");
      expect(capturedEnv?.HOME).toBe("/Users/tester");
      expect(capturedEnv?.ODT_HOST_TOKEN).toBeUndefined();
      expect(capturedEnv?.ODT_RUNTIME_CALLER_BINDING_ID).toBeUndefined();
      expect(capturedEnv?.OPENDUCKTOR_CONTROL_TOKEN).toBeUndefined();
    } finally {
      await client.dispose();
    }
  });
});
