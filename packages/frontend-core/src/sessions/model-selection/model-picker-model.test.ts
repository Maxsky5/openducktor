import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import {
  type AgentModelFavorite,
  agentModelFavoritesSchema,
  CODEX_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import type { ModelPickerCatalogResource, ModelPickerRuntime } from "./model-picker-model";
import {
  buildModelPickerItems,
  buildModelPickerRuntimesFromCatalogs,
  isSameModelPickerValue,
  modelPickerResourceFromCatalogQuery,
  modelPickerValueKey,
  sortModelPickerRuntimes,
  toModelPickerCatalogResource,
} from "./model-picker-model";

const catalog = (runtimeKind: "opencode" | "codex"): AgentModelCatalog => ({
  runtime: runtimeKind === "opencode" ? OPENCODE_RUNTIME_DESCRIPTOR : CODEX_RUNTIME_DESCRIPTOR,
  models: [
    {
      id: "openai/gpt-5",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "gpt-5",
      modelName: runtimeKind === "opencode" ? "GPT Five" : "GPT 5 Codex",
      variants: [],
    },
    {
      id: "proxy/sonnet",
      providerId: "proxy",
      providerName: "Anthropic Proxy",
      modelId: "sonnet",
      modelName: "Claude Sonnet",
      variants: [],
    },
  ],
  defaultModelsByProvider: {},
});

const resource = (runtimeKind: "opencode" | "codex"): ModelPickerCatalogResource => ({
  status: "ready",
  catalog: catalog(runtimeKind),
});

const model = { runtimeKind: "opencode" as const, providerId: "proxy", modelId: "sonnet" };
const favorite: AgentModelFavorite = {
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "opencode",
  providerId: "proxy",
  modelId: "sonnet",
};

const runtimes = [
  {
    descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
    resource: resource("opencode"),
    isEnabledForFavorites: true,
  },
  {
    descriptor: CODEX_RUNTIME_DESCRIPTOR,
    resource: resource("codex"),
    isEnabledForFavorites: true,
  },
];

describe("model-picker-model", () => {
  test("hides an excluded favorite until that provider model returns to the enabled list", () => {
    const original = catalog("opencode");
    const saved = [favorite];
    const favorites = (models: AgentModelCatalog) =>
      buildModelPickerItems({
        runtimes: [
          {
            descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
            resource: { status: "ready", catalog: models },
            isEnabledForFavorites: true,
          },
        ],
        favorites: saved,
        activeView: "favorites",
        searchQuery: "",
        lockedRuntimeKind: null,
      });
    const filtered = {
      ...original,
      models: original.models.slice(0, 1),
      disabledEntries: original.models.slice(1),
    };
    expect(favorites(filtered)).toEqual([]);
    expect(favorites(original).map((item) => item.value)).toEqual([model]);
  });
  test("keys exact runtime, provider, and model tuples", () => {
    expect(modelPickerValueKey(favorite)).not.toBe(
      modelPickerValueKey({ ...favorite, runtimeKind: "codex" }),
    );
    expect(isSameModelPickerValue(favorite, { ...favorite })).toBe(true);
    expect(isSameModelPickerValue(favorite, { ...favorite, providerId: "anthropic" })).toBe(false);
  });

  test("puts favorites first only inside a runtime view", () => {
    const items = buildModelPickerItems({
      runtimes,
      favorites: [favorite],
      activeView: "opencode",
      searchQuery: "",
      lockedRuntimeKind: null,
    });

    expect(items.map((item) => item.value)).toEqual([
      model,
      { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
    ]);
  });

  test("shows favorites saved as aliases on the model that the aliases point to", () => {
    const aliasCatalog = catalog("opencode");
    const savedAliases = [
      { ...favorite, modelId: "claude-sonnet" },
      { ...favorite, modelId: "sonnet-latest" },
    ];
    const items = buildModelPickerItems({
      runtimes: [
        {
          descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
          resource: {
            status: "ready",
            catalog: {
              ...aliasCatalog,
              models: aliasCatalog.models.map((model) =>
                model.modelId === "sonnet"
                  ? { ...model, aliases: ["claude-sonnet", "sonnet-latest"] }
                  : model,
              ),
            },
          },
          isEnabledForFavorites: true,
        },
      ],
      favorites: savedAliases,
      activeView: "favorites",
      searchQuery: "",
      lockedRuntimeKind: null,
    });

    expect(items.map(({ value, savedFavorites }) => ({ value, savedFavorites }))).toEqual([
      { value: model, savedFavorites: savedAliases },
    ]);
  });

  test("matches every search term across runtime, provider, and model text", () => {
    const items = buildModelPickerItems({
      runtimes,
      favorites: [favorite],
      activeView: "opencode",
      searchQuery: "codex openai gpt",
      lockedRuntimeKind: null,
    });

    expect(items.map((item) => item.value)).toEqual([
      { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
    ]);
  });

  test("does not let favorite status create an unrelated search match", () => {
    expect(
      buildModelPickerItems({
        runtimes,
        favorites: [favorite],
        activeView: "favorites",
        searchQuery: "unrelated",
        lockedRuntimeKind: null,
      }),
    ).toEqual([]);
  });

  test("filters search and Favorites to the locked runtime", () => {
    const codexFavorite = { ...favorite, runtimeKind: "codex" as const };
    const searchItems = buildModelPickerItems({
      runtimes,
      favorites: [favorite, codexFavorite],
      activeView: "favorites",
      searchQuery: "sonnet",
      lockedRuntimeKind: "codex",
    });
    const favoriteItems = buildModelPickerItems({
      runtimes,
      favorites: [favorite, codexFavorite],
      activeView: "favorites",
      searchQuery: "",
      lockedRuntimeKind: "codex",
    });

    expect(searchItems.map((item) => item.value)).toEqual([{ ...model, runtimeKind: "codex" }]);
    expect(favoriteItems.map((item) => item.value)).toEqual([{ ...model, runtimeKind: "codex" }]);
  });

  test("exposes cached catalog rows from a failed refresh", () => {
    const failedRuntimes: ModelPickerRuntime[] = [
      {
        descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
        isEnabledForFavorites: true,
        resource: {
          status: "failed",
          catalog: catalog("opencode"),
          error: "Catalog refetch failed",
          retry: async () => {},
        },
      },
    ];

    expect(
      buildModelPickerItems({
        runtimes: failedRuntimes,
        favorites: [],
        activeView: "opencode",
        searchQuery: "",
        lockedRuntimeKind: null,
      }).map((item) => item.value),
    ).toEqual([
      { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
      { runtimeKind: "opencode", providerId: "proxy", modelId: "sonnet" },
    ]);
  });

  test("keeps a cached catalog ready during a background refresh", () => {
    const retry = async () => {};
    expect(
      toModelPickerCatalogResource({
        catalog: catalog("opencode"),
        isLoading: false,
        error: null,
        isAvailable: true,
        unavailableReason: "Unavailable.",
        retry,
      }),
    ).toEqual({ status: "ready", catalog: catalog("opencode") });
    expect(
      toModelPickerCatalogResource({
        catalog: null,
        isLoading: true,
        error: null,
        isAvailable: true,
        unavailableReason: "Unavailable.",
        retry,
      }),
    ).toEqual({ status: "loading", catalog: null, retry });
  });

  test("shows the runtime reason, or the caller reason, for an unavailable catalog query", () => {
    const query = {
      runtimeKind: "opencode" as const,
      catalog: null,
      isLoading: false,
      isEnabled: true,
      error: null,
      unavailableReason: "OpenCode failed to start.",
      retry: async () => {},
    };

    expect(modelPickerResourceFromCatalogQuery(query, "Not loaded.")).toEqual({
      status: "unavailable",
      catalog: null,
      reason: "OpenCode failed to start.",
    });
    expect(
      modelPickerResourceFromCatalogQuery({ ...query, unavailableReason: null }, "Not loaded."),
    ).toEqual({ status: "unavailable", catalog: null, reason: "Not loaded." });
    expect(modelPickerResourceFromCatalogQuery(undefined, "Not loaded.")).toEqual({
      status: "unavailable",
      catalog: null,
      reason: "Not loaded.",
    });
  });

  test("groups model picker runtimes by harness order with default profiles first", () => {
    const ordered = sortModelPickerRuntimes(
      [
        {
          descriptor: CODEX_RUNTIME_DESCRIPTOR,
          runtimeProfileId: "codex:work",
          profileLabel: "Work",
          resource: resource("codex"),
          isEnabledForFavorites: true,
        },
        {
          descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
          runtimeProfileId: "opencode:fast",
          profileLabel: "Fast",
          resource: resource("opencode"),
          isEnabledForFavorites: true,
        },
        {
          descriptor: CODEX_RUNTIME_DESCRIPTOR,
          runtimeProfileId: "codex",
          profileLabel: "Codex",
          resource: resource("codex"),
          isEnabledForFavorites: true,
        },
        {
          descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
          runtimeProfileId: "opencode",
          profileLabel: "OpenCode",
          resource: resource("opencode"),
          isEnabledForFavorites: true,
        },
      ],
      ["opencode", "codex"],
    );

    expect(ordered.map((entry) => entry.runtimeProfileId)).toEqual([
      "opencode",
      "opencode:fast",
      "codex",
      "codex:work",
    ]);
  });

  test("scopes favorites per runtime profile while mapping legacy favorites to the default profile", () => {
    const codexCatalog = catalog("codex");
    const profiledRuntimes = buildModelPickerRuntimesFromCatalogs({
      runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
      profileTargets: [
        { runtimeKind: "codex", runtimeProfileId: "codex" },
        { runtimeKind: "codex", runtimeProfileId: "codex:work" },
      ],
      profiles: [
        { id: "codex", runtimeKind: "codex", name: "Codex" },
        { id: "codex:work", runtimeKind: "codex", name: "Work" },
      ],
      resources: ["codex", "codex:work"].map((runtimeProfileId) => ({
        runtimeKind: "codex" as const,
        runtimeProfileId,
        catalog: codexCatalog,
        isLoading: false,
        isEnabled: true,
        error: null,
        unavailableReason: null,
        retry: async () => {},
      })),
    });
    const legacyDefaultFavorite: AgentModelFavorite = {
      runnerId: TEST_RUNNER_ID,
      runtimeKind: "codex",
      providerId: "openai",
      modelId: "gpt-5",
    };
    const workFavorite: AgentModelFavorite = {
      runnerId: TEST_RUNNER_ID,
      runtimeKind: "codex",
      runtimeProfileId: "codex:work",
      providerId: "proxy",
      modelId: "sonnet",
    };

    const defaultItems = buildModelPickerItems({
      runtimes: profiledRuntimes,
      favorites: [legacyDefaultFavorite, workFavorite],
      activeView: "codex",
      searchQuery: "",
      lockedRuntimeKind: null,
    });
    const workItems = buildModelPickerItems({
      runtimes: profiledRuntimes,
      favorites: [legacyDefaultFavorite, workFavorite],
      activeView: "codex:work",
      searchQuery: "",
      lockedRuntimeKind: null,
    });
    const favoriteItems = buildModelPickerItems({
      runtimes: profiledRuntimes,
      favorites: [legacyDefaultFavorite, workFavorite],
      activeView: "favorites",
      searchQuery: "",
      lockedRuntimeKind: null,
    });

    expect(defaultItems.map((item) => ({ id: item.model.modelId, fav: item.isFavorite }))).toEqual([
      { id: "gpt-5", fav: true },
      { id: "sonnet", fav: false },
    ]);
    expect(workItems.map((item) => ({ id: item.model.modelId, fav: item.isFavorite }))).toEqual([
      { id: "sonnet", fav: true },
      { id: "gpt-5", fav: false },
    ]);
    expect(favoriteItems.map((item) => item.value)).toEqual([
      { runtimeKind: "codex", runtimeProfileId: "codex", providerId: "openai", modelId: "gpt-5" },
      {
        runtimeKind: "codex",
        runtimeProfileId: "codex:work",
        providerId: "proxy",
        modelId: "sonnet",
      },
    ]);
    expect(
      agentModelFavoritesSchema.parse(
        [...defaultItems, ...workItems].map((i) => ({ ...i.value, runnerId: TEST_RUNNER_ID })),
      ),
    ).toHaveLength(4);
  });
});
