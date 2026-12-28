import { describe, expect, test } from "bun:test";
import { createCodexAppServerClient } from "./app-server-client";
import type { CodexJsonRpcRequest, CodexJsonRpcTransport } from "./types";

describe("createCodexAppServerClient", () => {
  test("uses the canonical contract response schema", async () => {
    const transport: CodexJsonRpcTransport = {
      async request() {
        return {
          data: [
            {
              id: "gpt-5",
              model: "gpt-5",
              displayName: "GPT-5",
              description: "GPT-5 model",
              hidden: false,
              supportedReasoningEfforts: [],
              defaultReasoningEffort: "medium",
              inputModalities: ["text"],
              supportsPersonality: true,
              isDefault: true,
            },
          ],
          nextCursor: null,
        };
      },
    };

    await expect(createCodexAppServerClient(transport).modelList()).rejects.toThrow(
      "additionalSpeedTiers",
    );
  });

  test("sends cwd-scoped skills/list requests", async () => {
    const calls: CodexJsonRpcRequest[] = [];
    const transport: CodexJsonRpcTransport = {
      async request(request) {
        calls.push(request);
        return { data: [{ cwd: "/repo", skills: [], errors: [] }] };
      },
    };
    const client = createCodexAppServerClient(transport);

    await expect(client.skillsList({ cwds: ["/repo"], forceReload: false })).resolves.toEqual({
      data: [{ cwd: "/repo", skills: [], errors: [] }],
    });
    expect(calls).toEqual([
      {
        method: "skills/list",
        params: { cwds: ["/repo"], forceReload: false },
      },
    ]);
  });
});
