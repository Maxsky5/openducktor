import { expect, onTestFinished, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  HostEventEnvelope,
  ModelRef,
  ModelSettingsEdit,
  ModelSettingsUpdateInput,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createSqliteModelSettingsStore } from "../../adapters/sqlite/sqlite-model-settings-store";
import type { CommittedChange } from "../../ports/server-instance-port";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createSharedSettingsFixture } from "../../test-support/shared-settings-fixture";
import { createModelSettingsCommandHandlers } from "../../interface/commands/model-settings-command-handlers";
import { createModelSettingsService } from "./model-settings-service";
import type { RepositoryModelReads } from "./repository-model-reads";

const run = Effect.runPromise;
const opus: ModelRef = { runtimeKind: "claude", providerId: "claude", modelId: "opus" };
const haiku: ModelRef = { ...opus, modelId: "haiku" };

const openService = async () => {
  const root = await mkdtemp(path.join(tmpdir(), "odt-model-settings-"));
  const fixture = await createSharedSettingsFixture({ configPath: path.join(root, "config.json") });
  onTestFinished(async () => {
    await fixture.cleanup();
    await rm(root, { recursive: true, force: true });
  });
  const events: HostEventEnvelope[] = [];
  const notices: CommittedChange[] = [];
  const open = () =>
    createModelSettingsService({
      store: createSqliteModelSettingsStore(fixture.manager.withHostDatabase),
      publish: (event) => events.push(event),
      notify: (notice) => Effect.sync(() => void notices.push(notice)),
    });
  const service = open();
  let repositories: RepositoryModelReads = { repositories: [], failures: [] };
  const request = (input: ModelSettingsUpdateInput, host = service) =>
    run(host.update(input, () => Effect.sync(() => repositories)));
  /** Saves an edit, also when it breaks a default. */
  const save = async (edit: ModelSettingsEdit, host = service) => {
    const first = await request({ edit }, host);
    const result =
      first.status === "saved" ? first : await request({ edit, confirmed: first.impact }, host);
    if (result.status !== "saved") throw new Error("The host did not save a confirmed edit.");
    return result.settings;
  };
  const setRepositories = (next: RepositoryModelReads) => void (repositories = next);
  return { service, open, events, notices, request, save, setRepositories };
};

test("saves each level and reads it again in another host", async () => {
  const { service, open, events, notices, save } = await openService();
  const shared = { ...opus, variant: "high", speed: "fast" };
  const exception = { ...haiku, runtimeProfileId: "team" };
  await save({
    type: "default",
    runnerId: null,
    slot: { kind: "role", roleId: "build" },
    model: shared,
  });
  await save({
    type: "default",
    runnerId: TEST_RUNNER_ID,
    slot: { kind: "naming" },
    model: exception,
  });
  const saved = await save({
    type: "choices",
    runnerId: TEST_RUNNER_ID,
    models: [opus, haiku],
    enabled: false,
  });
  expect(events.at(-2)).toEqual({
    channel: "openducktor://model-settings-changed",
    payload: saved,
  });
  expect(notices).toEqual(Array(3).fill({ type: "model_settings" }));

  expect((await run(open().read())).levels).toEqual([
    {
      runnerId: TEST_RUNNER_ID,
      namingModel: exception,
      agentDefaults: {},
      choices: [
        { ...opus, enabled: false },
        { ...haiku, enabled: false },
      ],
    },
    { runnerId: null, agentDefaults: { build: shared }, choices: [] },
  ]);
  expect(await run(open().readInheritedDefaults(TEST_RUNNER_ID))).toEqual([
    { runnerId: TEST_RUNNER_ID, namingModel: exception, agentDefaults: {} },
    { runnerId: null, agentDefaults: { build: shared } },
  ]);
  expect(await run(service.readDisabledModels(TEST_RUNNER_ID, "claude"))).toEqual([
    { providerId: "claude", modelIds: ["opus", "haiku"] },
  ]);
});

test("refuses an unknown runner and a named profile for all runners", async () => {
  const { service, events, save } = await openService();
  await expect(
    save({
      type: "choices",
      runnerId: crypto.randomUUID(),
      models: [opus],
      enabled: false,
    }),
  ).rejects.toThrow("no longer registered");
  const handlers = createModelSettingsCommandHandlers(service, () =>
    Effect.succeed({ repositories: [], failures: [] }),
  );
  const edit = { ...defaultModel(opus), model: { ...opus, runtimeProfileId: "team" } };
  expect(() => handlers.model_settings_update({ edit })).toThrow(
    "Select a runner to use a named profile",
  );
  expect(events).toEqual([]);
  expect((await run(service.read())).levels).toEqual([]);
});

test("the favorites of each runner follow the shared list", async () => {
  const { service, events } = await openService();
  const favorite = { runnerId: TEST_RUNNER_ID, ...opus };
  expect(await run(service.updateFavorite({ target: favorite, favorite: true }))).toEqual([
    favorite,
  ]);
  expect((await run(service.read())).levels).toEqual([
    { runnerId: null, choices: [{ ...opus, favorite: true }], agentDefaults: {} },
  ]);
  expect(events.at(-1)).toEqual({
    channel: "openducktor://model-favorites-changed",
    payload: { runnerId: TEST_RUNNER_ID, favorites: [favorite] },
  });
});

test("concurrent edits both stay", async () => {
  const { service, open, save } = await openService();
  await Promise.all([save(turnOff(null, opus)), save(turnOff(null, haiku), open())]);
  const [shared] = (await run(service.read())).levels;
  expect(shared?.choices.map(({ modelId }) => modelId).sort()).toEqual(["haiku", "opus"]);
});

const website = {
  workspaceId: "website",
  workspaceName: "Website",
  runnerIds: [TEST_RUNNER_ID],
  defaultModel: opus,
  agentDefaults: {},
};
const turnOff = (runnerId: string | null, model = opus): ModelSettingsEdit => ({
  type: "choices",
  runnerId,
  models: [model],
  enabled: false,
});
const defaultModel = (model: ModelRef | null): ModelSettingsEdit => ({
  type: "default",
  runnerId: null,
  slot: { kind: "default" },
  model,
});

test("an edit that breaks defaults saves nothing until the user accepts all of them", async () => {
  const { service, request, save, events, setRepositories } = await openService();
  await save(defaultModel(opus));
  const saved = await run(service.read());
  const count = events.length;
  const first = await request({ edit: turnOff(null) });
  if (first.status !== "unconfirmed") throw new Error("The edit breaks the default.");
  expect(first.impact).toEqual({
    uses: [
      {
        owner: { type: "level", runnerId: null },
        slot: { kind: "default" },
        model: opus,
      },
    ],
    failures: [],
  });
  expect(await run(service.read())).toEqual(saved);
  expect(events).toHaveLength(count);

  // Another default starts to use the model while the user reads the question.
  setRepositories({ repositories: [website], failures: [] });
  const second = await request({ edit: turnOff(null), confirmed: first.impact });
  if (second.status !== "unconfirmed") throw new Error("The edit breaks a new default.");
  expect(second.impact.uses.map(({ owner }) => owner.type)).toEqual(["level", "repository"]);

  const third = await request({ edit: turnOff(null), confirmed: second.impact });
  expect(third).toMatchObject({
    status: "saved",
    settings: { levels: [{ choices: [{ ...opus, enabled: false }] }] },
  });
});

test("the check uses the defaults at the time of the save", async () => {
  const { service, save } = await openService();
  await save(defaultModel(opus));
  // Another edit clears the default while the runners still answer.
  const clearDuringReads = () =>
    Effect.promise(async () => {
      await save(defaultModel(null));
      return { repositories: [], failures: [] };
    });
  expect((await run(service.update({ edit: turnOff(null) }, clearDuringReads))).status).toBe(
    "saved",
  );
});

test("an unreadable repository asks first, but not when no model turns off", async () => {
  const { request, setRepositories } = await openService();
  const failure = {
    workspaceId: "website",
    workspaceName: "Website",
    runnerId: TEST_RUNNER_ID,
    message: "The runner is busy.",
  };
  setRepositories({ repositories: [], failures: [failure] });
  expect((await request({ edit: { type: "reset", runnerId: TEST_RUNNER_ID } })).status).toBe(
    "saved",
  );
  const asked = await request({ edit: turnOff(null) });
  if (asked.status !== "unconfirmed") throw new Error("The defaults are unknown.");
  expect(asked.impact).toEqual({ uses: [], failures: [failure] });
  const confirmed = await request({ edit: turnOff(null), confirmed: asked.impact });
  expect(confirmed.status).toBe("saved");
  expect((await request({ edit: turnOff(null) })).status).toBe("saved");
});
