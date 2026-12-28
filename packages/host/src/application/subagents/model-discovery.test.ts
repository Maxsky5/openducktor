import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Effect } from "effect";
import {
  odtStructuredToolResult,
  type AgentModelFavorite,
  type AgentSessionLiveRef,
  type RuntimeProfileSettings,
  type SubagentModelSearch,
} from "@openducktor/contracts";
import { HostValidationError } from "../../effect/host-errors";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { createModelDiscovery } from "./model-discovery";

const caller: AgentSessionLiveRef = {
  runtimeKind: "codex",
  runtimeProfileId: "codex",
  externalSessionId: "parent",
  runnerId: "runner",
  workspaceId: "repo",
  workingDirectory: "/repo",
};
const favorite: AgentModelFavorite = {
  runnerId: caller.runnerId,
  runtimeKind: "claude",
  modelId: "opus",
  providerId: "p",
  runtimeProfileId: "second",
};
const profile = (id: string): RuntimeProfileSettings => ({
  id,
  runtimeKind: "claude",
  name: id,
  enabled: true,
  arguments: [],
  loginFolder: null,
  executablePath: "claude",
  environment: [],
});
function fixture(
  catalogs: Record<string, string[] | null>,
  { failure, names }: { failure?: string; names?: Record<string, string> } = {},
) {
  const search = createModelDiscovery({
    profiles: {
      listActiveProfiles: () =>
        failure
          ? Effect.fail(new HostValidationError({ field: "profile", message: failure }))
          : Effect.succeed(Object.keys(catalogs).map(profile)),
    },
    digest: (bytes) => createHash("sha256").update(bytes).digest("base64url"),
    settings: {
      readGlobalConfig: () =>
        Effect.succeed({ ...createDefaultGlobalConfig(), agentModelFavorites: [favorite] }),
    },
    queries: {
      loadRuntimeCatalog: ({ runtimeProfileId }) => {
        const ids = catalogs[runtimeProfileId ?? ""];
        return Effect.succeed({
          models: ids
            ? {
                status: "available",
                catalog: {
                  models: ids.map((modelId) => ({
                    id: modelId,
                    modelId,
                    modelName: names?.[modelId] ?? modelId,
                    providerId: "p",
                    providerName: "secret",
                    variants: modelId === "opus2" ? [] : ["low", "high"],
                  })),
                  defaultModelsByProvider: {},
                },
              }
            : { status: "failed", message: "secret error" },
        });
      },
    },
  });
  return (input: SubagentModelSearch, ref = caller) =>
    Effect.runPromise(
      search(ref, { ...favorite, runtimeProfileId: "first", modelId: "model9" }, input),
    );
}
test("limits the entire page, ranks exact matches, current and favorite, and omits catalog details", async () => {
  const models = Array.from({ length: 10 }, (_, i) => "model" + i);
  const search = fixture({ first: [...models, "opus2"], second: ["opus"], offline: null });
  const first = await search({});
  expect(first.models).toHaveLength(8);
  expect(first.models.slice(0, 2).map((row) => row.modelId)).toEqual(["model9", "opus"]);
  expect(first.models[0]?.variants).toEqual(["low", "high"]);
  expect(first.remaining).toBe(4);
  expect(first.problem?.reason).toContain("offline");
  expect(JSON.stringify(first)).not.toContain("secret");
  const second = await search({ cursor: first.nextCursor });
  expect(second.remaining).toBe(0);
  expect(second.nextCursor).toBeUndefined();
  const matches = (await search({ query: "OpUS" })).models;
  expect(matches.map((row) => row.modelId)).toEqual(["opus", "opus2"]);
  expect(matches[1]).not.toHaveProperty("variants");
  expect((await search({ runtimeProfileId: "first", query: "none" })).problem).toBeUndefined();
  await expect(search({ cursor: first.nextCursor, query: "other" })).rejects.toThrow("Repeat");
  await expect(
    search({ cursor: first.nextCursor }, { ...caller, externalSessionId: "other" }),
  ).rejects.toThrow("Repeat");
});
test("matches all search words across the exact model ID and its display name", async () => {
  const search = fixture(
    { claude: ["claude-haiku-4-5", "claude-haiku-5-5"] },
    { names: { "claude-haiku-4-5": "Haiku 4.5", "claude-haiku-5-5": "Haiku 5.5" } },
  );
  const page = await search({ query: "Claude Haiku 5.5", runtimeKind: "claude" });
  expect(page.models.map((row) => row.modelId)).toEqual(["claude-haiku-5-5"]);
});

test("profile read errors never expose their raw detail or exceed the page budget", async () => {
  const search = fixture({}, { failure: "secret".repeat(900) });
  const failure = await search({}).then(
    () => null,
    (error: Error) => error.message,
  );
  expect(failure).toContain("repeat the search");
  expect(failure).not.toContain("secret");
  expect(Buffer.byteLength(JSON.stringify(failure))).toBeLessThan(4096);
});

test("escaped failed profiles cannot crowd a match out of a page or overflow the empty and oversized cases", async () => {
  const failed = Object.fromEntries(
    Array.from({ length: 10 }, (_, i) => [String(i) + "\\".repeat(45), null]),
  );
  const item = "🦆".repeat(90);
  const search = fixture({ ...failed, online: [item, "z".repeat(5000)] });
  const first = await search({});
  expect(first.models.map((row) => row.modelId)).toEqual([item]);
  expect(first.remaining).toBe(1);
  const last = await search({ cursor: first.nextCursor });
  expect(last.remaining).toBe(0);
  expect(last.nextCursor).toBeUndefined();
  expect(last.problem?.reason).toContain("too large");
  expect(last.problem?.correction).not.toContain("next page");
  const empty = await search({ query: "absent" });
  for (const page of [first, last, empty]) {
    expect(page.problem?.reason).toContain("claude/");
    expect(Buffer.byteLength(JSON.stringify(odtStructuredToolResult(page)))).toBeLessThanOrEqual(
      4096,
    );
  }
});

test("counts UTF-8 bytes and invalidates a cursor after a preference edit", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => "🦆".repeat(90) + i);
  const search = fixture({ first: ids });
  const first = await search({});
  expect(first.models.length).toBeLessThan(8);
  expect(first.remaining).toEqual(ids.length - first.models.length);
  expect(Buffer.byteLength(JSON.stringify(odtStructuredToolResult(first)))).toBeLessThanOrEqual(
    4096,
  );
  ids.pop();
  await expect(search({ cursor: first.nextCursor })).rejects.toThrow("Repeat");
  const large = await fixture({ first: ["a".repeat(5000), "fit"], offline: null })({});
  expect(large.problem?.reason).toContain("offline");
  expect(large.problem?.reason).toContain("too large");
  expect(large.models).toHaveLength(0);
  expect(large.remaining).toBe(1);
});
