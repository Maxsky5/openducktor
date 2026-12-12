import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { agentAssetQueryKeys } from "./agent-asset-query-keys";
import { invalidateAgentAssetReads } from "./agent-asset-queries";

const workspace = { runnerId: TEST_RUNNER_ID, workspace: { workspaceId: "repo" } };
const userScope = { runnerId: TEST_RUNNER_ID, workspace: null };

test("an MCP server change invalidates every asset read and every runtime catalog", async () => {
  const client = new QueryClient();
  const keys = [
    agentAssetQueryKeys.list("codex", workspace),
    agentAssetQueryKeys.mcpConnections("claude", userScope),
    ["runtime-catalog", "catalog", "repo", TEST_RUNNER_ID, "opencode", "opencode", "/repo"],
  ];
  const fileSearch = [
    "runtime-catalog",
    "file-search",
    "repo",
    TEST_RUNNER_ID,
    "codex",
    "codex",
    "/repo",
    "a",
  ];
  for (const key of [...keys, fileSearch]) client.setQueryData(key, ["cached"]);

  await invalidateAgentAssetReads(client, "mcp_server");

  for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  expect(client.getQueryState(fileSearch)?.isInvalidated).toBe(false);
});

test("a skill change keeps the MCP connection reads", async () => {
  const client = new QueryClient();
  const list = agentAssetQueryKeys.list("codex", workspace);
  const connections = agentAssetQueryKeys.mcpConnections("claude", workspace);
  for (const key of [list, connections]) client.setQueryData(key, ["cached"]);

  await invalidateAgentAssetReads(client, "skill");

  expect(client.getQueryState(list)?.isInvalidated).toBe(true);
  expect(client.getQueryState(connections)?.isInvalidated).toBe(false);
});

test("a toggle reads again only the lists of its runtime", async () => {
  const client = new QueryClient();
  const codex = agentAssetQueryKeys.list("codex", workspace);
  const claude = agentAssetQueryKeys.list("claude", workspace);
  for (const key of [codex, claude]) client.setQueryData(key, ["cached"]);

  await invalidateAgentAssetReads(client, "skill", "codex");

  expect(client.getQueryState(codex)?.isInvalidated).toBe(true);
  expect(client.getQueryState(claude)?.isInvalidated).toBe(false);
});
