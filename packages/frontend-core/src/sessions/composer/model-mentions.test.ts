import { expect, mock, test } from "bun:test";
import type { ModelTarget, RuntimeProfileEntry } from "@openducktor/contracts";
import type { RuntimeModelCatalogQueryResource } from "../../queries/use-runtime-model-catalogs";
import { findModelMentions, modelMentionDisplay, modelMenuText } from "./model-mentions";
import { sessionEntryFixture } from "../../test-support/session-directory-fixtures";
import {
  buildReferenceMenuItems,
  referenceMenuSectionHeaders,
} from "./composer-autocomplete-filters";

const profiles: RuntimeProfileEntry[] = [
  {
    id: "testing",
    name: "Team",
    runtimeKind: "opencode",
    revision: 1,
    removed: false,
    status: null,
  },
  {
    id: "claude",
    name: "Claude",
    runtimeKind: "claude",
    revision: 1,
    removed: false,
    status: null,
  },
];
const resources: RuntimeModelCatalogQueryResource[] = profiles.map(({ runtimeKind, id }) => ({
  runtimeKind,
  runtimeProfileId: id,
  isLoading: false,
  isEnabled: true,
  error: null,
  unavailableReason: null,
  retry: async () => {},
  catalog: {
    defaultModelsByProvider: {},
    models: [
      {
        id: "one",
        modelName: "Claude Opus",
        modelId: "company:opus",
        providerId: "anthropic",
        providerName: "Anthropic",
        variants: [],
      },
    ],
    disabledEntries: [
      {
        id: "two",
        modelName: "Hidden Opus",
        modelId: "hidden",
        providerId: "other",
        providerName: "Other",
        variants: [],
      },
    ],
  },
}));

test("distinguishes matches and qualifies by harness and profile without splitting a literal ID", () => {
  const search = (q: string) => findModelMentions(q, profiles, resources);
  expect(search("Opus").items.map((item) => item.target.runtimeProfileId)).toEqual([
    "testing",
    "claude",
  ]);
  for (const query of ["opus:opencode", "opus:team"]) {
    expect(search(query).items).toMatchObject([
      {
        harness: "OpenCode",
        profileName: "Team",
        providerName: "Anthropic",
        target: { runtimeProfileId: "testing", modelId: "company:opus", efforts: [] },
      },
    ]);
  }
  expect(search("opus:default").items).toMatchObject([
    { profileName: "Default", harness: "Claude" },
  ]);
  expect(search("company:opus").items).toHaveLength(2);
  expect(search("hidden")).toMatchObject({ items: [], notice: null });
  expect(search("hidden:team")).toMatchObject({
    items: [],
    notice: "No models match this search.",
  });
});

test("distinguishes providers and named profiles without repeating the harness or model", () => {
  const match = findModelMentions("opus:team", profiles, resources).items[0]!;
  expect(modelMenuText(match)).toMatchObject({
    title: "Claude Opus",
    subtitle: "OpenCode · Team · Anthropic",
    description: "company:opus",
  });
  const result = modelMenuText({
    ...match,
    label: "GPT-6 Luna",
    harness: "Codex",
    providerName: "Codex",
    profileName: "Default",
    target: {
      runtimeKind: "codex",
      runtimeProfileId: "codex",
      providerId: "codex",
      modelId: "gpt-6-luna",
    },
  });
  expect(result).toMatchObject({
    title: "GPT-6 Luna",
    subtitle: "Codex · Default",
    description: null,
  });
});

test("a profile-qualified model follows the current chat in a grouped reference menu", () => {
  const query = "opus:team";
  const entry = sessionEntryFixture(
    { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "current-family" },
    "Review opus:team",
  );
  const items = buildReferenceMenuItems({
    query,
    models: findModelMentions(query, profiles, resources).items,
    sessions: [{ ...entry, inCurrentContext: true }],
    subagents: [],
    files: [],
  });
  expect(items.map((item) => item.kind)).toEqual(["session", "model"]);
  expect([...referenceMenuSectionHeaders(items)]).toEqual([
    [0, "This chat"],
    [1, "Models"],
  ]);
});

test("a saved mention needs the exact enabled target and stays intact during loading", () => {
  const [resource] = resources;
  if (!resource) throw new Error("Missing test catalog");
  const target = {
    runtimeKind: "opencode",
    runtimeProfileId: "testing",
    providerId: "anthropic",
    modelId: "company:opus",
  } as const;
  const display = (overrides: Partial<ModelTarget>, catalogs = resources) =>
    modelMentionDisplay({ ...target, ...overrides }, catalogs, profiles);
  expect(modelMentionDisplay(target, resources, profiles)).toEqual({
    label: "Claude Opus · Team",
    unavailable: false,
  });
  expect(display({}, [])?.unavailable).toBe(true);
  expect(display({ runtimeKind: "claude" })?.unavailable).toBe(true);
  expect(display({ runtimeProfileId: "other" })?.unavailable).toBe(true);
  expect(display({ providerId: "other" })?.unavailable).toBe(true);
  expect(display({ providerId: "other", modelId: "hidden" })?.unavailable).toBe(true);
  expect(display({}, [{ ...resource, isLoading: true, catalog: null }])).toBeUndefined();
  expect(display({}, [{ ...resource, unavailableReason: "offline" }])?.unavailable).toBe(true);
  expect(display({}, [{ ...resource, error: "offline", catalog: null }])?.unavailable).toBe(true);
  expect(display({}, [{ ...resource, error: "refresh failed" }])?.unavailable).toBe(false);
});

test("a failed refresh reports the catalog error and keeps its last enabled choices", () => {
  const retry = mock(async () => {});
  const offline = mock(async () => {});
  const refreshed = findModelMentions("opus", profiles, [
    { ...resources[0]!, error: "failed", retry },
    { ...resources[1]!, unavailableReason: "runtime stopped", retry: offline },
  ]);
  expect(refreshed.error).toContain("Team");
  expect(refreshed.items.map(({ target }) => target.modelId)).toEqual(["company:opus"]);
  refreshed.retry?.();
  expect(retry).toHaveBeenCalledTimes(1);
  expect(offline).not.toHaveBeenCalled();
});

test("a loading or failed catalog keeps other references available", () => {
  const [a, b] = resources;
  if (!a || !b) throw new Error("Missing test catalogs");
  const results = findModelMentions("opus", profiles, [
    a,
    { ...b, catalog: null, error: "raw provider details" },
  ]);
  expect(results.error).toContain("Claude");
  expect(results.error).not.toContain("raw provider");
  expect(
    buildReferenceMenuItems({
      query: "opus",
      models: results.items,
      sessions: [],
      files: [{ id: "file", kind: "default", path: "opus.md", name: "opus.md" }],
      subagents: [{ id: "opus", name: "opus" }],
    }).map((item) => item.kind),
  ).toEqual(["subagent", "file", "model"]);
  expect(
    findModelMentions("opus", profiles, [a, { ...b, catalog: null, isLoading: true }]),
  ).toMatchObject({ isLoading: true, error: null, notice: null });
});
