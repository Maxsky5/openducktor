import { describe, expect, test } from "bun:test";
import type { AgentAssetDefinition, RuntimeKind } from "@openducktor/contracts";
import {
  type AgentAssetRuntimeSnapshot,
  addTarget,
  agentAssetTargets,
  creatableOfSnapshots,
  buildAgentAssetRows,
  filterAgentAssetRows,
  listingRuntime,
  toAgentAssetRuntimeSnapshot,
} from "./agent-asset-rows";
import { NO_NATIVE_FIELDS } from "../test-support/agent-asset-fixtures";

const skill = (overrides: Partial<AgentAssetDefinition> = {}): AgentAssetDefinition => ({
  id: "skill-claude-user",
  kind: "skill",
  name: "review",
  description: "Reviews code",
  level: "user",
  source: "user",
  sourceLabel: null,
  path: "/home/.claude/skills/review/SKILL.md",
  readers: ["claude"],
  gitTracked: false,
  active: true,
  enabled: true,
  stateReason: null,
  actions: { edit: true, delete: true, toggle: true, toggleReason: null },
  revision: "r1",
  content: {
    kind: "skill",
    instructions: "Review.",
    invocation: "agent_and_user",
    native: { format: "yaml", text: "", options: {} },
  },
  ...overrides,
});

const loaded = (
  runtimeKind: RuntimeKind,
  definitions: AgentAssetDefinition[],
): AgentAssetRuntimeSnapshot => ({
  runtimeKind,
  assets: { status: "loaded", definitions, nativeFields: NO_NATIVE_FIELDS, creatable: [] },
  connections: [],
  connectionsError: null,
});

describe("buildAgentAssetRows", () => {
  test("merges one shared file into one copy with every runtime that reads it", () => {
    const shared = skill({ id: "shared", readers: ["codex", "opencode"], level: "repository" });
    const rows = buildAgentAssetRows(
      [loaded("claude", []), loaded("codex", [shared]), loaded("opencode", [{ ...shared }])],
      "skill",
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]?.copies).toHaveLength(1);
    expect(rows[0]?.copies[0]?.activeIn).toEqual(["codex", "opencode"]);
    expect(rows[0]?.levels).toEqual(["repository"]);
    expect(rows[0]?.cells.claude).toEqual({ state: "not_present" });
    expect(rows[0]?.cells.codex?.state).toBe("enabled");
  });

  test("a cell says the runtime uses none of its definitions instead of offering Add", () => {
    const primary = skill({
      id: "primary",
      active: false,
      stateReason: "OpenCode uses a primary agent named helper.",
    });
    const [row] = buildAgentAssetRows([loaded("opencode", [primary])], "skill");

    expect(row?.cells.opencode).toEqual({
      state: "unused",
      reason: "OpenCode uses a primary agent named helper.",
    });
  });

  test("a cell shows the definition that the runtime uses, and its state", () => {
    const user = skill({ id: "user", active: false });
    const repo = skill({ id: "repo", level: "repository", enabled: false });
    const [row] = buildAgentAssetRows([loaded("claude", [user, repo])], "skill");

    expect(row?.levels).toEqual(["user", "repository"]);
    expect(row?.cells.claude).toMatchObject({ state: "disabled", definition: { id: "repo" } });
  });

  test("an MCP cell carries the connection state of its runtime", () => {
    const server = skill({ kind: "mcp_server", name: "docs", content: null });
    const snapshot: AgentAssetRuntimeSnapshot = {
      ...loaded("codex", [server]),
      connections: [
        { name: "docs", state: "needs_sign_in", error: null, signIn: { via: "runtime" } },
      ],
    };
    const [row] = buildAgentAssetRows([snapshot], "mcp_server");

    expect(row?.cells.codex).toMatchObject({
      connection: { status: "known", connection: { state: "needs_sign_in" } },
    });
    const checking = buildAgentAssetRows([{ ...snapshot, connections: null }], "mcp_server");
    expect(checking[0]?.cells.codex).toMatchObject({ connection: { status: "checking" } });
    const failed = buildAgentAssetRows(
      [{ ...snapshot, connections: null, connectionsError: "Boom." }],
      "mcp_server",
    );
    expect(failed[0]?.cells.codex).toMatchObject({
      connection: { status: "unknown", error: "Boom." },
    });
  });

  test("an unavailable or failed runtime is not available in every row", () => {
    const rows = buildAgentAssetRows(
      [
        loaded("claude", [skill()]),
        {
          runtimeKind: "codex",
          assets: { status: "unavailable", reason: "Codex runtime is disabled." },
          connections: null,
          connectionsError: null,
        },
        {
          runtimeKind: "opencode",
          assets: { status: "failed", reason: "Read failed." },
          connections: null,
          connectionsError: null,
        },
      ],
      "skill",
    );

    expect(rows[0]?.cells.codex).toEqual({ state: "not_available" });
    expect(rows[0]?.cells.opencode).toEqual({ state: "not_available" });
  });
});

test("filterAgentAssetRows matches the name and the description", () => {
  const rows = buildAgentAssetRows(
    [loaded("claude", [skill(), skill({ id: "x", name: "deploy", description: "Ships it" })])],
    "skill",
  );

  expect(filterAgentAssetRows(rows, "SHIPS").map((row) => row.name)).toEqual(["deploy"]);
  expect(filterAgentAssetRows(rows, " ").map((row) => row.name)).toEqual(["deploy", "review"]);
});

const SKILL_TARGET = {
  kind: "skill" as const,
  level: "user" as const,
  location: "skills",
  readers: ["claude" as const],
  nativeFormat: "yaml" as const,
  pathTemplate: "/skills/{name}/SKILL.md",
};

describe("toAgentAssetRuntimeSnapshot", () => {
  const empty = { data: undefined, error: null };

  test("a blocked runtime is unavailable with the status reason", () => {
    const snapshot = toAgentAssetRuntimeSnapshot({
      runtimeKind: "claude",
      readiness: { state: "blocked", message: "Claude runtime is disabled." },
      list: empty,
      connections: empty,
    });
    expect(snapshot.assets).toEqual({
      status: "unavailable",
      reason: "Claude runtime is disabled.",
    });
  });

  test("a first status check without a list is loading", () => {
    const first = toAgentAssetRuntimeSnapshot({
      runtimeKind: "claude",
      readiness: { state: "checking", message: "Loading runtime status..." },
      list: empty,
      connections: empty,
    });
    expect(first.assets.status).toBe("loading");
  });

  test("a failed list read is a failed load, and a failed connection read keeps the list", () => {
    const failed = toAgentAssetRuntimeSnapshot({
      runtimeKind: "claude",
      readiness: { state: "ready", message: null },
      list: { data: undefined, error: new Error("Boom.") },
      connections: empty,
    });
    const withList = toAgentAssetRuntimeSnapshot({
      runtimeKind: "claude",
      readiness: { state: "ready", message: null },
      list: {
        data: { definitions: [], nativeFields: NO_NATIVE_FIELDS, creatable: [SKILL_TARGET] },
        error: null,
      },
      connections: { data: undefined, error: new Error("No state.") },
    });

    expect(failed.assets).toEqual({ status: "failed", reason: "Boom." });
    expect(withList.assets).toEqual({
      status: "loaded",
      definitions: [],
      nativeFields: NO_NATIVE_FIELDS,
      creatable: [SKILL_TARGET],
    });
    expect(withList).toMatchObject({ connections: null, connectionsError: "No state." });
  });
});

describe("agent asset rows of several copies", () => {
  const userCopy = skill({ id: "user-copy", active: false });
  const repoCopy = skill({ id: "repo-copy", level: "repository", readers: ["codex", "opencode"] });
  const snapshots: AgentAssetRuntimeSnapshot[] = [
    loaded("claude", [userCopy]),
    {
      ...loaded("codex", [repoCopy]),
      assets: {
        status: "loaded",
        definitions: [repoCopy],
        nativeFields: NO_NATIVE_FIELDS,
        creatable: [{ ...SKILL_TARGET, level: "repository" }],
      },
    },
  ];

  test("the primary copy is the one that a runtime uses", () => {
    const [row] = buildAgentAssetRows(snapshots, "skill");
    expect(row?.primaryCopy.id).toBe("repo-copy");
    expect(listingRuntime(row!.primaryCopy)).toBe("codex");
  });

  test("a new copy starts from the editable copy in use, at its level", () => {
    const [row] = buildAgentAssetRows(snapshots, "skill");
    const targets = agentAssetTargets(creatableOfSnapshots(snapshots));

    expect(addTarget(targets, row!, "codex")).toMatchObject({
      status: "ready",
      level: "repository",
      copy: { id: "repo-copy" },
    });
    expect(addTarget(targets, row!, "claude")).toEqual({
      status: "no_store",
      level: "repository",
    });
  });

  test("a row of read-only copies cannot get a new copy", () => {
    const readOnly = skill({
      actions: { edit: false, delete: false, toggle: false, toggleReason: null },
    });
    const [row] = buildAgentAssetRows([loaded("claude", [readOnly])], "skill");
    expect(addTarget(agentAssetTargets([]), row!, "codex")).toEqual({ status: "read_only" });
  });
});
