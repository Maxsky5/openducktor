import { describe, expect, test } from "bun:test";
import { InterruptedTurnResumeError } from "@openducktor/core";
import type { RuntimeProfileVariableInput } from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { RuntimeProfileSecretStorePort } from "../../ports/runtime-profile-secret-store-port";
import type {
  RuntimeProfileDbWritePlan,
  RuntimeProfileStorePort,
  StoredRuntimeProfile,
} from "../../ports/runtime-profile-store-port";
import { createSecretRedactor, redactError } from "../../domain/runtimes/secret-redaction";
import { createRuntimeProfileService } from "./runtime-profile-service";

const makeDefaultProfiles = (): StoredRuntimeProfile[] => [
  {
    id: "codex",
    runtimeKind: "codex",
    name: "Codex",
    enabled: true,
    executablePath: "/usr/bin/codex",
    loginFolder: null,
    arguments: [],
    environment: [],
    createdAt: 0,
    removedAt: null,
    removed: false,
  },
  {
    id: "claude",
    runtimeKind: "claude",
    name: "Claude",
    enabled: false,
    executablePath: "",
    loginFolder: null,
    arguments: [],
    environment: [],
    createdAt: 0,
    removedAt: null,
    removed: false,
  },
];

const createFakeProfileStore = (initial: StoredRuntimeProfile[]) => {
  const rows = new Map(initial.map((profile) => [profile.id, { ...profile }]));
  const applyWritePlan = (plan: RuntimeProfileDbWritePlan) =>
    Effect.sync(() => {
      for (const created of plan.create) {
        rows.set(created.id, { ...created, removedAt: null, removed: false });
      }
      for (const updated of plan.update) {
        const existing = rows.get(updated.id);
        if (existing) rows.set(updated.id, { ...existing, ...updated });
      }
      for (const removed of plan.remove) {
        const existing = rows.get(removed.id);
        if (existing) {
          rows.set(removed.id, {
            ...existing,
            enabled: false,
            removedAt: removed.removedAt,
            removed: true,
          });
        }
      }
    });
  const store: RuntimeProfileStorePort = {
    list: (options) =>
      Effect.succeed(
        [...rows.values()].filter((profile) => options?.includeRemoved || !profile.removed),
      ),
    listRemovedSummaries: () =>
      Effect.succeed(
        [...rows.values()]
          .filter((profile) => profile.removed)
          .map(({ id, runtimeKind, name }) => ({ id, runtimeKind, name })),
      ),
    getById: (id) => Effect.succeed(rows.get(id) ?? null),
  };
  return { store, rows, applyWritePlan };
};

const SecretMapSchema = z.record(z.string(), z.string());

const createFakeSecretStore = () => {
  const raw = new Map<string, string>();
  const store: RuntimeProfileSecretStorePort = {
    read: (profileId) =>
      Effect.succeed(
        raw.has(profileId) ? SecretMapSchema.parse(JSON.parse(raw.get(profileId)!)) : null,
      ),
    save: (profileId, secrets) =>
      Effect.sync(() => {
        raw.set(profileId, JSON.stringify(secrets));
      }),
    delete: (profileId) =>
      Effect.sync(() => {
        raw.delete(profileId);
      }),
    snapshot: (profileId) => Effect.succeed(raw.get(profileId) ?? null),
    restore: (profileId, payload) =>
      Effect.sync(() => {
        if (payload === null) raw.delete(profileId);
        else raw.set(profileId, payload);
      }),
  };
  return { store, raw };
};

describe("runtime-profile-service", () => {
  test("a missing patch preserves disabled models and an empty patch clears them", async () => {
    const [codex] = makeDefaultProfiles();
    const disabledModels = [{ providerId: "openai", modelIds: ["one"] }];
    const { store: profileStore } = createFakeProfileStore([{ ...codex!, disabledModels }]);
    const service = createRuntimeProfileService({
      profileStore,
      secretStore: createFakeSecretStore().store,
      readEnv: Effect.sync(() => ({})),
      checkDirectory: () => Effect.succeed({ exists: true, isDirectory: true }),
    });
    const renamed = await Effect.runPromise(
      service.planPatch({ patch: { update: [{ id: "codex", name: "Team" }] } }),
    );
    expect(renamed.dbPlan.update[0]?.disabledModels).toEqual(disabledModels);
    const clear = await Effect.runPromise(
      service.planPatch({ patch: { update: [{ id: "codex", disabledModels: [] }] } }),
    );
    expect(clear.dbPlan.update[0]).toBeDefined();
    expect(clear.dbPlan.update[0]?.disabledModels ?? []).toEqual([]);
  });
  test("creates a profile with secrets, validates rules, and resolves launch environment with redaction", async () => {
    const { store: profileStore, applyWritePlan } = createFakeProfileStore(makeDefaultProfiles());
    const { store: secretStore, raw: secretRaw } = createFakeSecretStore();
    const service = createRuntimeProfileService({
      profileStore,
      secretStore,
      readEnv: Effect.sync(() => ({
        PATH: "/usr/bin",
        ODT_HOST_TOKEN: "should-be-stripped",
        OPENAI_BASE_URL: "https://host.example",
      })),
      checkDirectory: (dir) =>
        Effect.succeed({ exists: dir === "/Users/me/.codex-work", isDirectory: true }),
      createId: () => "codex-work",
      now: () => 1000,
    });

    const edit = {
      patch: {
        create: [
          {
            runtimeKind: "codex" as const,
            name: "Work",
            enabled: true,
            executablePath: "/usr/local/bin/codex",
            loginFolder: "/Users/me/.codex-work",
            arguments: ["--strict-config"],
            environment: [
              { name: "OPENAI_BASE_URL", secret: false as const, value: "" },
              { name: "OPENAI_API_KEY", secret: true as const, value: "sk-super-secret-123" },
            ],
          },
        ],
      },
    };
    const plan = await Effect.runPromise(service.planPatch(edit));
    const createdProfileIds = plan.dbPlan.create.map((profile) => profile.id);
    expect(createdProfileIds).toEqual(["codex-work"]);

    await Effect.runPromise(
      service.commitPatch({
        edit,
        createdProfileIds,
        check: () => null,
        commitDb: applyWritePlan,
      }),
    );

    expect(secretRaw.get("codex-work")).toBe(
      JSON.stringify({ OPENAI_API_KEY: "sk-super-secret-123" }),
    );

    const launch = await Effect.runPromise(
      service.resolveLaunchSettingsById("codex-work", { includeSecrets: true }),
    );
    expect(launch.env.ODT_HOST_TOKEN).toBeUndefined();
    expect(launch.env.OPENAI_BASE_URL).toBe("");
    expect(launch.env.OPENAI_API_KEY).toBe("sk-super-secret-123");
    expect(launch.env.CODEX_HOME).toBe("/Users/me/.codex-work");
    expect(launch.arguments).toEqual(["--strict-config"]);
    expect(launch.redact("Failed with key sk-super-secret-123!")).toBe(
      "Failed with key [REDACTED]!",
    );
  });

  test("restores secret store snapshot if database commit fails", async () => {
    const initial = makeDefaultProfiles();
    initial[0]!.environment = [{ name: "API_KEY", secret: true }];
    const { store: profileStore } = createFakeProfileStore(initial);
    const { store: secretStore, raw: secretRaw } = createFakeSecretStore();
    secretRaw.set("codex", JSON.stringify({ API_KEY: "old-secret" }));

    const service = createRuntimeProfileService({
      profileStore,
      secretStore,
      readEnv: Effect.sync(() => ({})),
      checkDirectory: () => Effect.succeed({ exists: true, isDirectory: true }),
    });

    const edit = {
      patch: {
        update: [
          {
            id: "codex",
            environment: [{ name: "API_KEY", secret: true as const, value: "new-secret" }],
          },
        ],
      },
    };

    const exit = await Effect.runPromise(
      Effect.result(
        service.commitPatch({
          edit,
          createdProfileIds: [],
          check: () => null,
          commitDb: () =>
            Effect.fail(new HostOperationError({ operation: "test.commit", message: "db boom" })),
        }),
      ),
    );
    expect(exit._tag).toBe("Failure");
    expect(secretRaw.get("codex")).toBe(JSON.stringify({ API_KEY: "old-secret" }));
  });

  test("a refused plan changes no secret and writes nothing", async () => {
    const initial = makeDefaultProfiles();
    initial[0]!.environment = [{ name: "API_KEY", secret: true }];
    const { store: profileStore } = createFakeProfileStore(initial);
    const { store: secretStore, raw: secretRaw } = createFakeSecretStore();
    secretRaw.set("codex", JSON.stringify({ API_KEY: "old-secret" }));
    const service = createRuntimeProfileService({
      profileStore,
      secretStore,
      readEnv: Effect.sync(() => ({})),
      checkDirectory: () => Effect.succeed({ exists: true, isDirectory: true }),
    });
    let writes = 0;

    const refused = await Effect.runPromise(
      Effect.flip(
        service.commitPatch({
          edit: {
            patch: {
              update: [
                {
                  id: "codex",
                  environment: [{ name: "API_KEY", secret: true, value: "new-secret" }],
                },
              ],
            },
          },
          createdProfileIds: [],
          check: () => new HostValidationError({ message: "changed during review" }),
          commitDb: () => Effect.sync(() => void writes++),
        }),
      ),
    );

    expect(refused.message).toBe("changed during review");
    expect(writes).toBe(0);
    expect(secretRaw.get("codex")).toBe(JSON.stringify({ API_KEY: "old-secret" }));
  });

  test("rejects duplicate names case-insensitively, missing login folders, and default removal", async () => {
    const { store: profileStore } = createFakeProfileStore(makeDefaultProfiles());
    const { store: secretStore } = createFakeSecretStore();
    const service = createRuntimeProfileService({
      profileStore,
      secretStore,
      readEnv: Effect.sync(() => ({})),
      checkDirectory: () => Effect.succeed({ exists: false, isDirectory: false }),
    });

    const dupResult = await Effect.runPromise(
      Effect.result(
        service.planPatch({
          patch: {
            create: [
              {
                runtimeKind: "codex",
                name: "codex",
                enabled: false,
                executablePath: "",
                loginFolder: null,
                arguments: [],
                environment: [],
              },
            ],
          },
        }),
      ),
    );
    expect(dupResult._tag).toBe("Failure");

    const missingFolder = await Effect.runPromise(
      Effect.result(
        service.planPatch({
          patch: {
            update: [{ id: "codex", loginFolder: "/nonexistent/folder" }],
          },
        }),
      ),
    );
    expect(missingFolder._tag).toBe("Failure");
    if (missingFolder._tag === "Failure") {
      expect(missingFolder.failure.message).toContain("/nonexistent/folder");
    }

    const defaultRemove = await Effect.runPromise(
      Effect.result(service.planPatch({ patch: { remove: ["codex"] } })),
    );
    expect(defaultRemove._tag).toBe("Failure");
  });

  test("fails launch settings when a declared secret cannot be read and redacts longest secrets first", async () => {
    const initial = makeDefaultProfiles();
    initial[0]!.environment = [{ name: "TOKEN", secret: true }];
    const { store: profileStore } = createFakeProfileStore(initial);
    const { store: secretStore } = createFakeSecretStore();
    const service = createRuntimeProfileService({
      profileStore,
      secretStore,
      readEnv: Effect.sync(() => ({})),
      checkDirectory: () => Effect.succeed({ exists: true, isDirectory: true }),
    });

    const failed = await Effect.runPromise(
      Effect.result(service.resolveLaunchSettingsById("codex", { includeSecrets: true })),
    );
    expect(failed._tag).toBe("Failure");
    if (failed._tag === "Failure") {
      expect(failed.failure.message).toContain("TOKEN");
      expect(failed.failure.message).toContain("Codex");
    }

    const redact = createSecretRedactor({ A: "abc", B: "abcdef" });
    expect(redact("token=abcdef and abc")).toBe("token=[REDACTED] and [REDACTED]");

    const op = redactError(
      new HostOperationError({
        operation: "op.test",
        message: "leak abcdef",
        cause: new InterruptedTurnResumeError({
          reason: "probe_failed",
          message: "resume abcdef",
          nativeOutcome: "refused",
        }),
      }),
      redact,
    );
    expect(op).toBeInstanceOf(HostOperationError);
    expect(op.message).toBe("leak [REDACTED]");
    expect(op.cause).toBeInstanceOf(InterruptedTurnResumeError);
    if (op.cause instanceof InterruptedTurnResumeError) {
      expect(op.cause.message).toBe("resume [REDACTED]");
      expect(op.cause.nativeOutcome).toBe("refused");
    }

    const validation = redactError(
      new HostValidationError({ field: "env", message: "bad abcdef" }),
      redact,
    );
    expect(validation).toBeInstanceOf(HostValidationError);
    expect(validation.message).toBe("bad [REDACTED]");
  });

  test("rejects disabled profiles in resolveLaunchSettingsById without reading secrets", async () => {
    const initial = makeDefaultProfiles();
    initial[0]!.enabled = false;
    initial[0]!.environment = [{ name: "SECRET_TOKEN", secret: true }];
    const { store: profileStore } = createFakeProfileStore(initial);
    let readCalls = 0;
    const { store: baseSecretStore } = createFakeSecretStore();
    const secretStore: RuntimeProfileSecretStorePort = {
      ...baseSecretStore,
      read: (profileId) => {
        readCalls += 1;
        return baseSecretStore.read(profileId);
      },
    };
    const service = createRuntimeProfileService({
      profileStore,
      secretStore,
      readEnv: Effect.sync(() => ({})),
      checkDirectory: () => Effect.succeed({ exists: true, isDirectory: true }),
    });

    const failed = await Effect.runPromise(
      Effect.flip(service.resolveLaunchSettingsById("codex", { includeSecrets: true })),
    );
    expect(readCalls).toBe(0);
    expect(failed.message).toContain("Codex");
    expect(failed.message).toContain("disabled");
    expect(failed.message).toContain("Settings > Agent runtimes");
  });

  test("each commit keeps the secrets that the secure store has at the commit", async () => {
    const initial = makeDefaultProfiles();
    initial[1]!.environment = [
      { name: "SECRET_A", secret: true },
      { name: "SECRET_B", secret: true },
    ];
    const { store: profileStore, applyWritePlan } = createFakeProfileStore(initial);
    const { store: secretStore } = createFakeSecretStore();
    await Effect.runPromise(secretStore.save("claude", { SECRET_A: "old-a", SECRET_B: "old-b" }));
    const service = createRuntimeProfileService({
      profileStore,
      secretStore,
      readEnv: Effect.sync(() => ({})),
      checkDirectory: () => Effect.succeed({ exists: true, isDirectory: true }),
    });

    const commit = (environment: RuntimeProfileVariableInput[]) =>
      service.commitPatch({
        edit: { patch: { update: [{ id: "claude", environment }] } },
        createdProfileIds: [],
        check: () => null,
        commitDb: applyWritePlan,
      });

    await Effect.runPromise(
      commit([
        { name: "SECRET_A", secret: true, value: "new-a" },
        { name: "SECRET_B", secret: true, keep: true },
      ]),
    );
    await Effect.runPromise(
      commit([
        { name: "SECRET_A", secret: true, keep: true },
        { name: "SECRET_B", secret: true, value: "new-b" },
      ]),
    );

    expect(await Effect.runPromise(secretStore.read("claude"))).toEqual({
      SECRET_A: "new-a",
      SECRET_B: "new-b",
    });
  });

  test("reports unknown custom profile IDs with null runtimeKind in resolveLaunchSettingsById", async () => {
    const { store: profileStore } = createFakeProfileStore(makeDefaultProfiles());
    const { store: secretStore } = createFakeSecretStore();
    const service = createRuntimeProfileService({
      profileStore,
      secretStore,
      readEnv: Effect.sync(() => ({})),
      checkDirectory: () => Effect.succeed({ exists: true, isDirectory: true }),
    });

    const unknownFailure = await Effect.runPromise(
      Effect.flip(
        service.resolveLaunchSettingsById("missing-custom-id", { includeSecrets: false }),
      ),
    );
    expect(unknownFailure._tag).toBe("HostResourceError");
    if (unknownFailure._tag === "HostResourceError") {
      expect(unknownFailure.details).toMatchObject({
        runtimeKind: null,
        runtimeProfileId: "missing-custom-id",
        state: "removed",
      });
    }
  });
});
