import { describe, expect, test } from "bun:test";
import type { MachineResources } from "@openducktor/contracts";
import { GIGABYTE } from "@openducktor/core";
import { Clock, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { HostOperationError } from "../../effect/host-errors";
import type { MachineLoad, MachineVolume } from "../../domain/machine-resources/machine-facts";
import { createMachineResourcesService } from "./machine-resources-service";

const volume = (id: string, freeGb: number): MachineVolume => ({
  id,
  name: id,
  freeBytes: freeGb * GIGABYTE,
  totalBytes: 1000 * GIGABYTE,
});

type Failure = Effect.Effect<never, HostOperationError>;
type MachineFacts = Pick<MachineLoad, "memory" | "memoryPressure"> & {
  drives: string[] | null;
  checkouts: string[];
  /** The lists that fail instead of giving their facts. */
  failures: { drives?: Failure; checkouts?: Failure };
  volumes: Map<string, Effect.Effect<MachineVolume | null, HostOperationError>>;
};

/** A Linux machine with changeable facts. Its CPU works half of the time. */
const machine = () => {
  const facts: MachineFacts = {
    memory: { value: { totalBytes: 32 * GIGABYTE, availableBytes: 11 * GIGABYTE } },
    memoryPressure: { value: { source: "linux_psi", fullAvg10: 0 } },
    drives: null,
    checkouts: [],
    failures: {},
    volumes: new Map([["/config", Effect.succeed(volume("root", 400))]]),
  };
  const volumeReads: string[] = [];
  let loadReads = 0;
  const service = createMachineResourcesService({
    port: {
      readLoad: () =>
        Effect.gen(function* () {
          loadReads += 1;
          const now = yield* Clock.currentTimeMillis;
          const { memory, memoryPressure } = facts;
          return { cpuTicks: { value: { busy: now / 2, total: now } }, memory, memoryPressure };
        }),
      readVolume: (path) =>
        Effect.suspend(() => {
          volumeReads.push(path);
          return facts.volumes.get(path) ?? Effect.succeed(null);
        }),
      listWslDrives: () =>
        Effect.suspend(() => facts.failures.drives ?? Effect.succeed(facts.drives)),
    },
    checkouts: {
      list: () =>
        Effect.suspend(
          () =>
            facts.failures.checkouts ??
            Effect.succeed(
              facts.checkouts.map((repoPath) => ({
                workspaceId: repoPath,
                repoPath,
                worktreeBasePath: null,
              })),
            ),
        ),
    },
    worktreeBases: { managedRoots: (_checkout, repoPath) => [`${repoPath}-worktrees`] },
    configRoot: "/config",
  });
  /** Reads `afterMs` after the last read, and lets the CPU samples and the disk limits pass. */
  const read = (afterMs = 2_000) =>
    Effect.gen(function* () {
      yield* TestClock.adjust(afterMs);
      const fiber = yield* Effect.forkChild(service.read());
      for (let step = 0; step < 4; step += 1) yield* TestClock.adjust(500);
      return yield* Fiber.join(fiber);
    });
  return { facts, service, read, volumeReads, loadReads: () => loadReads };
};

const run = <A, E>(work: Effect.Effect<A, E>) =>
  Effect.runPromise(work.pipe(Effect.provide(TestClock.layer())));
const problems = ({ alerts }: MachineResources) =>
  alerts.map((alert) => (alert.kind === "memory" ? "memory" : alert.disk.id));

describe("machine resources", () => {
  test("gives the CPU use between two samples, the used memory, and one disk for each volume", () =>
    run(
      Effect.gen(function* () {
        const { facts, read } = machine();
        facts.checkouts = ["/repo", "/missing"];
        facts.volumes.set("/repo", Effect.succeed(volume("data", 50)));
        facts.volumes.set("/repo-worktrees", Effect.succeed(volume("root", 400)));
        const resources = yield* read();
        expect(resources.cpu).toEqual({ status: "ok", value: { usedPercent: 50 } });
        expect(resources.memory).toEqual({
          status: "ok",
          value: { usedBytes: 21 * GIGABYTE, totalBytes: 32 * GIGABYTE },
        });
        expect(resources.disks.map(({ id }) => id)).toEqual(["root", "data"]);
        expect(resources).toMatchObject({ wsl: false, alerts: [] });
      }),
    ));

  test("shares a measure for one second and uses a recent CPU sample after it", () =>
    run(
      Effect.gen(function* () {
        const { service, read, loadReads } = machine();
        const readers = [
          yield* Effect.forkChild(service.read()),
          yield* Effect.forkChild(service.read()),
        ];
        yield* TestClock.adjust(500);
        const [first, second] = yield* Effect.forEach(readers, Fiber.join);
        expect(second).toBe(first!);
        // The first measure takes two CPU samples. The next one compares with the last sample.
        expect(loadReads()).toBe(2);
        yield* read();
        expect(loadReads()).toBe(3);
      }),
    ));

  test("watches the Windows drives of a WSL machine, and a drive with a repository shows once", () =>
    run(
      Effect.gen(function* () {
        const { facts, read } = machine();
        facts.drives = ["/mnt/c", "/mnt/d"];
        facts.checkouts = ["/mnt/d/repo"];
        facts.volumes.set("/mnt/c", Effect.succeed(volume("C:", 90)));
        facts.volumes.set("/mnt/d", Effect.succeed(volume("D:", 90)));
        facts.volumes.set("/mnt/d/repo", Effect.succeed(volume("D:", 90)));
        const resources = yield* read();
        expect(resources.wsl).toBe(true);
        expect(resources.disks.map(({ id }) => id)).toEqual(["root", "D:", "C:"]);
      }),
    ));
});

const failed = (message: string): Failure =>
  Effect.fail(new HostOperationError({ operation: "test", message }));
const spaces = ({ disks }: MachineResources) =>
  disks.map(({ name, space }) => [name, space.status === "ok" ? "ok" : space.reason]);

describe("the WSL disk", () => {
  test("is watched when every folder is on a Windows drive", () =>
    run(
      Effect.gen(function* () {
        const { facts, read } = machine();
        facts.drives = ["/mnt/c"];
        facts.volumes.set("/config", Effect.succeed(volume("C:", 90)));
        facts.volumes.set("/mnt/c", Effect.succeed(volume("C:", 90)));
        facts.volumes.set("/", Effect.succeed(volume("WSL", 2)));
        const resources = yield* read();
        expect(resources.disks.map(({ id }) => id)).toEqual(["C:", "WSL"]);
        expect(problems(resources)).toEqual(["WSL"]);
      }),
    ));

  test("is watched without a Windows drive", () =>
    run(
      Effect.gen(function* () {
        const { facts, read } = machine();
        facts.drives = [];
        facts.volumes.set("/", Effect.succeed(volume("WSL", 90)));
        expect((yield* read()).disks.map(({ id }) => id)).toEqual(["root", "WSL"]);
      }),
    ));
});

describe("one failed source", () => {
  test("a failed folder list keeps its disks and their alerts as unknown", () =>
    run(
      Effect.gen(function* () {
        const { facts, read } = machine();
        facts.drives = ["/mnt/c"];
        facts.checkouts = ["/repo"];
        facts.volumes.set("/", Effect.succeed(volume("root", 400)));
        facts.volumes.set("/mnt/c", Effect.succeed(volume("C:", 1)));
        facts.volumes.set("/repo", Effect.succeed(volume("data", 1)));
        expect(problems(yield* read())).toEqual(["data", "C:"]);
        facts.failures = { drives: failed("No mounts."), checkouts: failed("No checkouts.") };
        const resources = yield* read();
        expect(resources.wsl).toBe(true);
        expect(spaces(resources)).toEqual([
          ["root", "ok"],
          ["data", "No checkouts."],
          ["C:", "No mounts."],
        ]);
        expect(resources.alerts.map(({ freeBytes }) => freeBytes)).toEqual([null, null]);
      }),
    ));

  test("a list that was never read gives its reason, and no disk", () =>
    run(
      Effect.gen(function* () {
        const { facts, read } = machine();
        facts.checkouts = ["/one", "/two"];
        facts.volumes.set("/one", Effect.succeed(volume("one", 1)));
        facts.volumes.set("/two", Effect.succeed(volume("two", 1)));
        facts.failures.checkouts = failed("No checkouts.");
        const unread = yield* read();
        expect(spaces(unread)).toEqual([["root", "ok"]]);
        expect(unread.unreadLists).toEqual([{ list: "repositories", reason: "No checkouts." }]);
        facts.failures = {};
        expect((yield* read()).alerts.map(({ startedAtMs }) => startedAtMs)).toEqual([null, null]);
      }),
    ));
});

describe("machine alerts", () => {
  test("starts below the limit, stays between the limits, and ends above the end limit", () =>
    run(
      Effect.gen(function* () {
        const { facts, read } = machine();
        expect(problems(yield* read())).toEqual([]);
        facts.volumes.set("/config", Effect.succeed(volume("root", 9)));
        const [started] = (yield* read()).alerts;
        expect(started?.startedAtMs).toBeNumber();
        expect(started?.freeBytes).toBe(9 * GIGABYTE);
        facts.volumes.set("/config", Effect.succeed(volume("root", 12)));
        expect((yield* read()).alerts[0]?.startedAtMs).toBe(started!.startedAtMs);
        facts.volumes.set("/config", Effect.succeed(volume("root", 13)));
        expect(problems(yield* read())).toEqual([]);
        facts.volumes.set("/config", Effect.succeed(volume("root", 9)));
        expect((yield* read()).alerts[0]?.startedAtMs).toBeGreaterThan(started!.startedAtMs!);
      }),
    ));

  test("keeps memory and each disk as separate problems, without a start time at the first check", () =>
    run(
      Effect.gen(function* () {
        const { facts, read } = machine();
        facts.checkouts = ["/repo"];
        facts.volumes.set("/config", Effect.succeed(volume("root", 9)));
        facts.volumes.set("/repo", Effect.succeed(volume("data", 1)));
        facts.memory = { value: { totalBytes: 32 * GIGABYTE, availableBytes: GIGABYTE } };
        facts.memoryPressure = { value: { source: "linux_psi", fullAvg10: 40 } };
        const { alerts } = yield* read();
        expect(alerts.map(({ kind, startedAtMs }) => [kind, startedAtMs])).toEqual([
          ["memory", null],
          ["disk", null],
          ["disk", null],
        ]);
      }),
    ));

  test("a full disk of a new repository has no start time, and its next episode has one", () =>
    run(
      Effect.gen(function* () {
        const { facts, read } = machine();
        yield* read();
        facts.checkouts = ["/new"];
        facts.volumes.set("/new", Effect.succeed(volume("new", 1)));
        expect((yield* read()).alerts.map(({ startedAtMs }) => startedAtMs)).toEqual([null]);
        facts.volumes.set("/new", Effect.succeed(volume("new", 90)));
        expect((yield* read()).alerts).toEqual([]);
        facts.volumes.set("/new", Effect.succeed(volume("new", 1)));
        expect((yield* read()).alerts[0]?.startedAtMs).toBeNumber();
      }),
    ));

  test("a failed read keeps a running problem without its value", () =>
    run(
      Effect.gen(function* () {
        const { facts, read } = machine();
        facts.volumes.set("/config", Effect.succeed(volume("root", 9)));
        yield* read();
        facts.volumes.set("/config", failed("The disk failed."));
        const resources = yield* read();
        expect(resources.disks).toEqual([
          {
            id: "root",
            name: "root",
            space: { status: "unavailable", reason: "The disk failed." },
          },
        ]);
        expect(resources.alerts).toMatchObject([{ kind: "disk", freeBytes: null }]);
      }),
    ));

  test("a disk that leaves the machine ends its problem", () =>
    run(
      Effect.gen(function* () {
        const { facts, read } = machine();
        facts.checkouts = ["/usb"];
        facts.volumes.set("/usb", Effect.succeed(volume("usb", 1)));
        expect(problems(yield* read())).toEqual(["usb"]);
        facts.volumes.set("/usb", Effect.succeed(null));
        const unmounted = yield* read();
        expect(unmounted.disks.map(({ id }) => id)).toEqual(["root"]);
        expect(problems(unmounted)).toEqual([]);
      }),
    ));
});

describe("a disk that does not answer", () => {
  test("is unavailable after one second, and later measures neither wait nor read it again", () =>
    run(
      Effect.gen(function* () {
        const { facts, service, read, volumeReads } = machine();
        facts.checkouts = ["/net"];
        facts.volumes.set("/net", Effect.never);
        const first = yield* read();
        expect(first.cpu.status).toBe("ok");
        expect(first.disks).toMatchObject([
          { id: "root", space: { status: "ok" } },
          { name: "/net", space: { status: "unavailable" } },
        ]);
        // The recent CPU sample and the known slow disk leave nothing to wait for.
        yield* TestClock.adjust(1_500);
        expect((yield* service.read()).disks).toHaveLength(2);
        expect(volumeReads.filter((path) => path === "/net")).toHaveLength(1);
      }),
    ));

  test("its first answer already shows a full disk, so the problem has no start time", () =>
    run(
      Effect.gen(function* () {
        const { facts, read } = machine();
        facts.checkouts = ["/slow"];
        facts.volumes.set("/slow", Effect.sleep(1_800).pipe(Effect.as(volume("slow", 1))));
        expect((yield* read()).alerts).toEqual([]);
        facts.volumes.set("/slow", Effect.succeed(volume("slow", 1)));
        expect((yield* read()).alerts).toMatchObject([{ startedAtMs: null }]);
      }),
    ));
});
