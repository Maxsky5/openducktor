import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import { createCodexAppServerTransportRegistry } from "./codex-app-server-transport-registry";

describe("createCodexAppServerTransportRegistry", () => {
  test("routes app-server operations to the registered runtime transport", async () => {
    const calls: unknown[] = [];
    const port = createCodexAppServerTransportRegistry();
    port.registerTransport("runtime-1", {
      request(input) {
        calls.push({ method: "request", input });
        return Effect.succeed({ data: [], nextCursor: null });
      },
      respond(input) {
        calls.push({ method: "respond", input });
        return Effect.succeed(undefined);
      },
    });
    await expect(
      Effect.runPromise(
        port.request({
          runtimeId: "runtime-1",
          method: "model/list",
          params: {},
        }),
      ),
    ).resolves.toEqual({ data: [], nextCursor: null });
    await expect(
      Effect.runPromise(
        port.respond({
          runtimeId: "runtime-1",
          requestId: 7,
          result: { decision: "approved" },
        }),
      ),
    ).resolves.toBeUndefined();
    expect(calls).toEqual([
      {
        method: "request",
        input: { method: "model/list", params: {} },
      },
      { method: "respond", input: { requestId: 7, result: { decision: "approved" } } },
    ]);
  });
  test("reports a history page that Codex sent in a wrong form as an invalid runtime response", async () => {
    const port = createCodexAppServerTransportRegistry();
    port.registerTransport("runtime-1", {
      request: () => Effect.fail(new HostValidationError({ message: "data must be a list" })),
      respond: () => Effect.void,
    });

    const error = await Effect.runPromise(
      Effect.flip(
        port.listThreadTurns({
          runtimeId: "runtime-1",
          threadId: "thread-1",
          cursor: null,
          limit: 10,
          sortDirection: "desc",
          itemsView: "full",
        }),
      ),
    );

    expect(error.failure).toMatchObject({
      code: "invalid_runtime_response",
      summary: "Codex returned invalid conversation history.",
      detail: "data must be a list",
    });
  });
  test("fails fast when a runtime transport is missing or duplicated", async () => {
    const port = createCodexAppServerTransportRegistry();
    await expect(
      Effect.runPromise(port.request({ runtimeId: "runtime-1", method: "model/list", params: {} })),
    ).rejects.toThrow("Codex app-server transport not found for runtime runtime-1");
    await expect(
      Effect.runPromise(
        port.respond({
          runtimeId: "runtime-1",
          requestId: 7,
          result: { decision: "approved" },
        }),
      ),
    ).rejects.toThrow("Codex app-server transport not found for runtime runtime-1");
    const transport = {
      request() {
        return Effect.succeed({ data: [], nextCursor: null });
      },
      respond() {
        return Effect.succeed(undefined);
      },
    };
    port.registerTransport("runtime-1", transport);
    expect(() => port.registerTransport("runtime-1", transport)).toThrow(
      "Codex app-server transport already registered for runtime runtime-1",
    );
    port.unregisterTransport("runtime-1");
    await expect(
      Effect.runPromise(port.request({ runtimeId: "runtime-1", method: "model/list", params: {} })),
    ).rejects.toThrow("Codex app-server transport not found for runtime runtime-1");
  });
});
