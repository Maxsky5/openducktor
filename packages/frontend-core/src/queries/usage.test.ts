import { describe, expect, mock, test } from "bun:test";
import { type UsageReportReadInput, usageReportSchema } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import {
  markUsageReportRefresh,
  pruneUsageReportsForRuntimes,
  sameUsageReportRuntimes,
  usageReportQueryOptions,
  type UsageReportSelection,
} from "./usage";

const EMPTY_REPORT = usageReportSchema.parse({
  timeZone: "UTC",
  range: { start: "2026-11-20", end: "2026-11-21" },
  granularity: "day",
  resultAt: "2026-11-21T10:00:00.000Z",
  pricing: { source: "models.dev", updatedAt: null, issue: null },
  totals: {
    tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, processed: 0 },
    unmeasured: 0,
    sessions: 0,
    complete: true,
    cost: { usd: 0, state: "none", unpricedTokens: 0 },
  },
  periods: [],
  byRuntime: [],
  byModel: [],
  byProject: [],
  coverage: [],
});

describe("usageReportQueryOptions", () => {
  test("canonicalizes enabled runtimes so query keys and forced refresh markers are order-independent", async () => {
    const usageReportRead = mock(async (_input: UsageReportReadInput) => EMPTY_REPORT);
    const connection = createTestClientConnection({
      host: createTestHostConnection({ client: { usageReportRead } }),
    });
    const input: UsageReportSelection = { range: { kind: "last_30_days" }, runtime: null };
    const optionsA = usageReportQueryOptions(input, ["claude", "codex"]);
    const optionsB = usageReportQueryOptions(input, ["codex", "claude", "codex"]);

    expect(optionsA.queryKey).toEqual(optionsB.queryKey);
    expect(sameUsageReportRuntimes(optionsA.queryKey, ["codex", "claude"])).toBe(true);

    markUsageReportRefresh(connection.queryClient, input, ["codex", "claude"]);
    await connection.queryClient.fetchQuery(optionsA);
    expect(usageReportRead.mock.calls[0]?.[0]).toEqual({
      ...input,
      runnerId: TEST_RUNNER_ID,
      refresh: true,
    });
  });

  test("prunes pending refresh markers from another runtime set while preserving matching ones", async () => {
    const usageReportRead = mock(async (_input: UsageReportReadInput) => EMPTY_REPORT);
    const connection = createTestClientConnection({
      host: createTestHostConnection({ client: { usageReportRead } }),
    });
    const input: UsageReportSelection = { range: { kind: "last_30_days" }, runtime: null };

    // Pruning for the same runtime set preserves the newly handed-off refresh marker.
    markUsageReportRefresh(connection.queryClient, input, ["claude"]);
    pruneUsageReportsForRuntimes(connection.queryClient, ["claude"]);
    await connection.queryClient.fetchQuery(usageReportQueryOptions(input, ["claude"]));
    expect(usageReportRead.mock.calls[0]?.[0]).toEqual({
      ...input,
      runnerId: TEST_RUNNER_ID,
      refresh: true,
    });

    // Pruning for a different runtime set clears any stale pending refresh marker.
    markUsageReportRefresh(connection.queryClient, input, ["codex"]);
    pruneUsageReportsForRuntimes(connection.queryClient, ["claude"]);
    await connection.queryClient.fetchQuery(usageReportQueryOptions(input, ["codex"]));
    expect(usageReportRead.mock.calls[1]?.[0]).toEqual({ ...input, runnerId: TEST_RUNNER_ID });
  });
});
