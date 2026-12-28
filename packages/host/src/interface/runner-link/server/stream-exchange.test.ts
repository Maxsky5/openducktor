import { expect, test } from "bun:test";
import { RUNNER_STREAM_LIMIT, RUNNER_STREAMS } from "@openducktor/contracts/runner-link";
import { Effect, Fiber } from "effect";
import { openEmbeddedRunnerLink } from "../../../composition/node/shared/embedded-runner-link";
import { createInMemoryLinkTransport } from "../../../infrastructure/runner-link/in-memory-link-transport";
import { createRunnerStreams } from "../../../infrastructure/runner-link/runner-streams";
import type { RunnerStreamHandler } from "../../../ports/runner-stream-port";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { ignoreSessionFacts } from "../../../test-support/runner-link-stubs";
import { readStreamBytes } from "../stream-bytes";
import { refuseUnknownCommand } from "../runner-link-operations";
import { createStreamExchange } from "./stream-exchange";

test.each(["open", "end"])(
  "ends an incomplete transfer if the runner replies without %s",
  async (missing) => {
    const [transport] = createInMemoryLinkTransport();
    const streams = createRunnerStreams(transport);
    const exchange = createStreamExchange({
      runnerId: TEST_RUNNER_ID,
      welcome: { protocolVersion: 1, optionalCapabilities: [RUNNER_STREAMS] },
      expectStream: streams.expect,
      requester: {
        async request(request, options) {
          options?.onRequestId?.(1);
          if (missing === "end" && request.method === "invoke")
            streams.receive(
              {
                type: "open",
                streamId: String(request.args.streamId),
                requestId: 1,
                purpose: "preview",
              },
              null,
            );
          return null;
        },
      },
    });
    const result = await Effect.runPromise(
      Effect.flip(exchange({ purpose: "preview", path: "attachment" }, (stream) => stream.read())),
    );
    expect(result.message).toContain("incomplete");
  },
);

/** A real link to a runner that sends each file when the test opens its gate. */
const openFileLink = async () => {
  const started: string[] = [];
  const gates = new Map<string, () => void>();
  const stream: RunnerStreamHandler = async (resource, output) => {
    if (resource.purpose === "terminal") {
      await output.write(Uint8Array.of(1));
      return { result: null };
    }
    if (resource.purpose !== "preview") throw new Error("Unexpected resource.");
    started.push(resource.path);
    await new Promise<void>((resolve) => gates.set(resource.path, resolve));
    await output.write(new TextEncoder().encode(resource.path));
    return { result: null };
  };
  const responder = { invoke: refuseUnknownCommand, isCancellable: () => false };
  const link = await openEmbeddedRunnerLink({
    runnerId: TEST_RUNNER_ID,
    appVersion: "1.0.0",
    runnerSide: () => ({ ...responder, stream }),
    serverSide: () => ({
      responder,
      onHostEvent: () => {},
      onHostEventBatch: () => {},
      applySessionFact: ignoreSessionFacts,
    }),
    reportFailure: (cause) => {
      throw cause;
    },
  });
  const file = (path: string) =>
    link.serverEnd
      .exchange({ purpose: "preview", path }, (input) => readStreamBytes(input, 100))
      .pipe(Effect.map(({ value }) => new TextDecoder().decode(value)));
  /** Starts the files and waits until the link has no free slot. */
  const fill = async (count: number) => {
    const names = Array.from({ length: count }, (_, index) => `file-${index}`);
    const fibers = names.map((name) => Effect.runFork(file(name)));
    while (started.length < RUNNER_STREAM_LIMIT) await Bun.sleep(1);
    return { names, fibers };
  };
  return { link, file, fill, started, open: (path: string) => gates.get(path)?.() };
};

test("a transfer waits for a free slot while a terminal opens at once", async () => {
  const { link, fill, started, open } = await openFileLink();
  try {
    const { names, fibers } = await fill(RUNNER_STREAM_LIMIT + 3);
    const terminal = await Effect.runPromise(
      link.serverEnd.exchange({ purpose: "terminal" }, (input) => readStreamBytes(input, 1)),
    );
    expect(terminal.value).toEqual(Buffer.of(1));
    expect(started).toEqual(names.slice(0, RUNNER_STREAM_LIMIT));

    for (let index = 0; index < names.length; index++) {
      while (started.length <= index) await Bun.sleep(1);
      open(names[index] ?? "");
    }
    expect(await Promise.all(fibers.map((fiber) => Effect.runPromise(Fiber.join(fiber))))).toEqual(
      names,
    );
  } finally {
    link.close();
  }
});

test("a cancelled transfer leaves the queue, and a closed link fails the waiting transfers", async () => {
  const { link, file, fill, started, open } = await openFileLink();
  const { names, fibers } = await fill(RUNNER_STREAM_LIMIT);
  const cancelled = Effect.runFork(file("cancelled"));
  const next = Effect.runFork(file("next"));
  const last = Effect.runFork(file("last"));
  await Effect.runPromise(Fiber.interrupt(cancelled));
  open(names[0] ?? "");
  while (!started.includes("next")) await Bun.sleep(1);
  expect(started).not.toContain("cancelled");

  link.close();
  const results = await Promise.all(
    [...fibers.slice(1), next, last].map((fiber) =>
      Effect.runPromise(Effect.flip(Fiber.join(fiber))),
    ),
  );
  for (const { message } of results) expect(message).toContain("closed");
  expect(started).not.toContain("last");
});
