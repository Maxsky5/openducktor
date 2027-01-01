import { expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { HostOperationError } from "../../effect/host-errors";
import { selectedRunnerId } from "../../ports/runner-registry-port";
import { createRepositoryModelReads } from "./repository-model-reads";

const ONLINE = "20000000-0000-4000-8000-000000000001";
const BROKEN = "20000000-0000-4000-8000-000000000002";
const OFFLINE = "20000000-0000-4000-8000-000000000003";
const ASLEEP = "20000000-0000-4000-8000-000000000004";
const LOST = "20000000-0000-4000-8000-000000000005";
type Input = Parameters<typeof createRepositoryModelReads>[0];
type Config = Effect.Success<ReturnType<Input["settings"]["getEffectiveRepoConfig"]>>;
type Connection = Effect.Success<ReturnType<Input["registry"]["resolve"]>>;
type RunnerList = Effect.Success<ReturnType<Input["registry"]["list"]>>;

const model = (modelId: string) =>
  ({ runtimeKind: "claude", providerId: "claude", modelId }) as const;

test("each online runner reads its checkout, and the server answers for the others", async () => {
  const workspace = (workspaceId: string, closed = false) => ({
    workspaceId,
    workspaceName: workspaceId.toUpperCase(),
    closed,
  });
  const read = createRepositoryModelReads({
    settingsConfig: {
      readWorkspaceCatalogSnapshot: () =>
        Effect.succeed({
          catalogRevision: 1,
          workspaceOrder: ["site", "docs", "old"],
          workspaces: [workspace("site"), workspace("docs"), workspace("old", true)],
        }),
    },
    registry: {
      listBindings: () =>
        Effect.succeed(
          [ONLINE, BROKEN, OFFLINE, ASLEEP, LOST].map((runnerId) => ({
            runnerId,
            workspaceId: "site",
          })),
        ),
      // SAFETY: the reads use only the ID and the status of a runner.
      list: () =>
        Effect.succeed({
          runners: [
            { runnerId: ONLINE, status: "online" },
            { runnerId: BROKEN, status: "online" },
            { runnerId: ASLEEP, status: "online" },
            { runnerId: LOST, status: "online" },
            { runnerId: OFFLINE, status: "offline" },
          ],
        } as RunnerList),
      isCurrent: ({ authority }) => authority.runnerId !== LOST,
      resolve: ({ runnerId }) =>
        // SAFETY: the reads use only the ID of the connection.
        Effect.succeed({ authority: { runnerId } } as Connection),
    },
    settings: {
      getEffectiveRepoConfig: (_workspace, source) =>
        Effect.gen(function* () {
          const runnerId = source === "server" ? "server" : yield* selectedRunnerId;
          if (runnerId === ASLEEP) return yield* Effect.never;
          if (runnerId === BROKEN || runnerId === LOST)
            return yield* new HostOperationError({ operation: "test", message: "No answer." });
          // SAFETY: the reads use only the default models of a config.
          return { defaultModel: model(runnerId), agentDefaults: {} } as Config;
        }),
    },
  });
  const site = { workspaceId: "site", workspaceName: "SITE" };
  const docs = { workspaceId: "docs", workspaceName: "DOCS" };
  const { repositories, failures } = await Effect.runPromise(
    Effect.gen(function* () {
      const reads = yield* Effect.forkChild(read());
      yield* TestClock.adjust("3 seconds");
      return yield* Fiber.join(reads);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  expect(repositories).toMatchObject([
    { ...site, runnerIds: [ONLINE], defaultModel: model(ONLINE) },
    { ...site, runnerIds: [LOST], defaultModel: model("server") },
    { ...site, runnerIds: [OFFLINE], defaultModel: model("server") },
    { ...docs, runnerIds: [], defaultModel: model("server") },
  ]);
  expect(failures).toEqual([
    { ...site, runnerId: BROKEN, message: "No answer." },
    { ...site, runnerId: ASLEEP, message: expect.stringContaining("did not answer") },
  ]);
});
