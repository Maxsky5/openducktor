import { expect, onTestFinished, spyOn, test } from "bun:test";
import {
  REMOTE_BASELINE_CAPABILITIES,
  REMOTE_CONNECTION_HEADER,
  REMOTE_PROTOCOL_VERSION,
  type RemoteHostDescriptor,
} from "@openducktor/contracts";
import { remoteError, type RemoteHttpResponse, type RemoteTransport } from "./index";
import { openRemoteSocket } from "./socket";
import {
  createAuthorizedRemoteTestClient,
  TEST_CONNECTION_TOKEN,
  TEST_HOST_ID,
} from "./test-support/authorization";
import { createFakeHostChannel } from "./test-support/host-channel";

const RUNS = 250;
const STEPS = 40;
const BACKOFF_MS = [500, 1_000, 2_000, 4_000, 8_000, 15_000];

/** A repeatable random source, so a failed run can run again from its seed. */
const randomFrom = (seed: number) => {
  let value = seed;
  return (limit: number): number => {
    value = (value + 0x6d2b79f5) | 0;
    let mixed = Math.imul(value ^ (value >>> 15), 1 | value);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
  };
};

/**
 * Gives the test control of each timer: the reconnect timers wait for the test, the deadlines never
 * pass, and the zero delays of the fake channel run in the next task.
 */
const controlTimers = () => {
  const planned = new Map<ReturnType<typeof setTimeout>, () => void>();
  const deadline = setTimeout(() => {}, 0);
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(
    // SAFETY: the replacement has the call signature of `setTimeout`. Only Node's `__promisify__`
    // member, which no code here calls, is missing.
    ((callback: () => void, delay = 0) => {
      if (delay === 0) {
        setImmediate(callback);
        return deadline;
      }
      if (!BACKOFF_MS.includes(delay)) return deadline;
      const timer = createTimerId();
      planned.set(timer, callback);
      return timer;
    }) as typeof setTimeout,
  );
  const clears = spyOn(globalThis, "clearTimeout").mockImplementation(
    // SAFETY: the code here clears only the timers that `setTimeout` returned.
    ((timer: ReturnType<typeof setTimeout>) => void planned.delete(timer)) as typeof clearTimeout,
  );
  onTestFinished(() => {
    timers.mockRestore();
    clears.mockRestore();
  });
  return {
    planned: () => planned.size,
    run(index: number) {
      const [timer, callback] = [...planned][index]!;
      planned.delete(timer);
      callback();
    },
  };
};
/** An inactive timer object that only identifies one planned callback. */
const nativeSetTimeout = globalThis.setTimeout;
const nativeClearTimeout = globalThis.clearTimeout;
const createTimerId = () => {
  const timer = nativeSetTimeout(() => {}, 0);
  nativeClearTimeout(timer);
  return timer;
};

/** Runs the tasks and microtasks that need no decision of the test. */
const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

type Step = "discover" | "negotiate" | "synchronize" | "release";
type Gate = { step: Step; signal: AbortSignal; pass(): void; fail(cause: Error): void };

const host: RemoteHostDescriptor = {
  shell: "web",
  appVersion: "host",
  hostInstanceId: "instance-1",
  hostId: TEST_HOST_ID,
  accessPolicy: "pairing",
  protocols: [
    { version: REMOTE_PROTOCOL_VERSION, capabilities: [...REMOTE_BASELINE_CAPABILITIES] },
  ],
};
const json = <T>(value: T, status = 200): RemoteHttpResponse => ({
  status,
  headers: {},
  body: (async function* () {
    if (status !== 204) yield new TextEncoder().encode(JSON.stringify(value));
  })(),
});

/** A client whose discovery, negotiation, synchronization, and release each wait for the test. */
const controlledClient = () => {
  const gates = new Set<Gate>();
  const admitted = new Set<string>();
  const releases = new Map<string, number>();
  const hold = (step: Step, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const end = (settleGate: () => void) => () => {
        gates.delete(gate);
        settleGate();
      };
      const gate: Gate = {
        step,
        signal,
        pass: end(resolve),
        fail: (cause) => end(() => reject(cause))(),
      };
      gates.add(gate);
    });
  const channel = createFakeHostChannel();
  const transport: RemoteTransport = {
    async request(method, url, headers, signal) {
      if (method === "DELETE") {
        const id = headers[REMOTE_CONNECTION_HEADER]!;
        releases.set(id, (releases.get(id) ?? 0) + 1);
        admitted.delete(id);
        await hold("release", signal);
        return json(null, 204);
      }
      if (!url.endsWith("/connections")) {
        await hold("discover", signal);
        return json(host);
      }
      await hold("negotiate", signal);
      const connectionId = crypto.randomUUID();
      admitted.add(connectionId);
      return json({
        status: "accepted",
        connectionToken: TEST_CONNECTION_TOKEN,
        host,
        connectionId,
        protocolVersion: REMOTE_PROTOCOL_VERSION,
        missingOptionalCapabilities: [],
      });
    },
    openSocket: (_url, protocol, headers, signal, onFrame, onClose) =>
      openRemoteSocket(channel.createSocket, protocol, headers, signal, onFrame, onClose),
  };
  const remote = createAuthorizedRemoteTestClient(
    "https://host.example/remote",
    {
      appVersion: "client",
      supportedProtocolVersions: [REMOTE_PROTOCOL_VERSION],
      requiredCapabilities: [...REMOTE_BASELINE_CAPABILITIES],
      optionalCapabilities: [],
    },
    transport,
    ({ signal }) => hold("synchronize", signal),
  );
  return { remote, gates, channel, admitted, releases };
};

test("a selected client always has a connection, a running attempt, or a planned one", async () => {
  const timers = controlTimers();
  const covered = new Map<string, number>();
  for (let seed = 1; seed <= RUNS; seed += 1) {
    const random = randomFrom(seed);
    const client = controlledClient();
    const { remote, gates, channel } = client;
    const trail: string[] = [];
    let selected = true;
    let active = true;
    let retryOnLoss = false;
    let caller = new AbortController();
    let retried = 0;
    const ignore = (operation: Promise<void>) => void operation.catch(() => {});
    const retry = () => {
      ignore(remote.retry());
      retried = remote.readState().generation;
    };
    remote.subscribeState((state) => {
      if (state.status !== "disconnected" || !retryOnLoss) return;
      retryOnLoss = false;
      retry();
    });
    const check = () => {
      const { status, generation } = remote.readState();
      const where = `seed ${seed}: ${trail.join(", ")} -> ${status}`;
      const owned = [...gates].filter(
        ({ step, signal }) => (step === "discover" || step === "synchronize") && !signal.aborted,
      );
      const running =
        owned.length + [...gates].filter(({ step }) => step === "negotiate").length > 0;
      // Only one attempt can own the connection.
      if (owned.length > 1) throw new Error(`Two attempts run. ${where}`);
      if (channel.sockets.filter((socket) => !socket.closed).length > 1)
        throw new Error(`Two channels stay open. ${where}`);
      const waits = selected && active;
      if (waits && !["connected", "failed"].includes(status) && !running && timers.planned() === 0)
        throw new Error(`Nothing reconnects. ${where}`);
      if (status === "disconnected" && timers.planned() === 0)
        throw new Error(`No attempt is planned. ${where}`);
      if ((!waits || ["connected", "failed"].includes(status)) && timers.planned() > 0)
        throw new Error(`An unneeded attempt is planned. ${where}`);
      if (generation === retried && status !== "disconnected" && timers.planned() > 0)
        throw new Error(`A planned attempt can end a manual retry. ${where}`);
      if ([...client.releases.values()].some((count) => count > 1))
        throw new Error(`An admission was released twice. ${where}`);
    };
    const step = async (name: string, run: () => void) => {
      trail.push(name);
      covered.set(name, (covered.get(name) ?? 0) + 1);
      run();
      await settle();
      check();
    };
    const connect = () => {
      caller = new AbortController();
      ignore(remote.connect({ signal: caller.signal }));
    };
    await step("connect", connect);
    for (let count = 0; count < STEPS; count += 1) {
      const waiting = [...gates];
      const gate = waiting[random(Math.max(1, waiting.length))];
      const action = random(25);
      if (timers.planned() > 1 && random(2) === 0) await step("early attempt", () => timers.run(1));
      else if (action < 8 && gate) await step(`pass ${gate.step}`, gate.pass);
      else if (action < 11 && gate)
        await step(`fail ${gate.step}`, () => gate.fail(new Error("The network is down.")));
      else if (action < 14 && timers.planned() > 0) await step("backoff", () => timers.run(0));
      else if (action === 14 || (action > 20 && action < 24))
        await step("online", () => remote.networkReturned());
      else if (action === 15) await step("close channel", () => channel.closeAll());
      else if (action === 16)
        await step("retry", () => {
          selected = true;
          retry();
        });
      else if (action === 17) await step("retry on loss", () => void (retryOnLoss = true));
      else if (action === 18)
        await step(active ? "pause" : "resume", () => {
          active = !active;
          remote.setActive(active);
        });
      else if (action === 19)
        await step(selected ? "disconnect" : "connect", () => {
          selected = !selected;
          if (selected) connect();
          else ignore(remote.disconnect());
        });
      else if (action === 24 && gate?.step === "discover")
        await step("refuse discover", () =>
          gate.fail(remoteError("invalid_endpoint", "This is no host.", "Correct the address.")),
        );
      else if (action === 20 && selected && !caller.signal.aborted) {
        // Only the attempt that the caller started, and that still runs, ends with its signal.
        await step("cancel", () => {
          const before = remote.readState();
          caller.abort(new Error("The user canceled."));
          const after = remote.readState();
          if (before.status !== "idle" && after.status === "idle") selected = false;
        });
      }
    }
    // The client recovers from each state by its own timers when the host answers again.
    if (!active) {
      active = true;
      await step("resume", () => remote.setActive(true));
    }
    if (!selected) {
      selected = true;
      await step("connect", () => ignore(remote.connect()));
    }
    // Only the user can correct a permanent failure.
    if (remote.readState().status === "failed") await step("connect", connect);
    retryOnLoss = false;
    for (let count = 0; count < 20 && remote.readState().status !== "connected"; count += 1) {
      const gate = [...gates].find((candidate) => candidate.step !== "release");
      if (gate) await step(`pass ${gate.step}`, gate.pass);
      else if (timers.planned() > 0) await step("backoff", () => timers.run(0));
    }
    if (remote.readState().status !== "connected")
      throw new Error(`The client did not recover. seed ${seed}: ${trail.join(", ")}`);
    while (gates.size > 0) for (const gate of gates) await step(`pass ${gate.step}`, gate.pass);
    // Every admission except the current one was released once.
    expect(client.admitted.size).toBe(1);
    ignore(remote.disconnect());
    for (const gate of gates) gate.pass();
    await settle();
  }
  // Each action ran often enough to meet the others in many orders.
  const rare = [
    "pass discover",
    "pass negotiate",
    "pass synchronize",
    "pass release",
    "fail discover",
    "fail negotiate",
    "fail synchronize",
    "fail release",
    "refuse discover",
    "backoff",
    "early attempt",
    "online",
    "close channel",
    "retry",
    "retry on loss",
    "pause",
    "resume",
    "connect",
    "cancel",
    "disconnect",
  ].filter((action) => (covered.get(action) ?? 0) < 20);
  expect(rare).toEqual([]);
});
