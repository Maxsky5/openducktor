import { expect, test } from "bun:test";
import type { UsageReportReadInput } from "@openducktor/contracts";
import { createTestClientConnection } from "../test-support/test-client-connection";
import {
  markUsageReportRefresh,
  pruneUsageReportsForRuntimes,
  usageReportQueryOptions,
  type UsageReportSelection,
} from "./usage";

test("usage keeps a refresh across equivalent runtime lists and drops it when the set changes", async () => {
  const requests: UsageReportReadInput[] = [];
  const connection = createTestClientConnection({
    client: {
      usageReportRead: async (request) => {
        requests.push(request);
        return { report: null, incomplete: true, contributors: [], missing: [] };
      },
    },
  });
  const { queryClient } = connection;
  const input: UsageReportSelection = { range: { kind: "last_30_days" }, runtime: null };
  try {
    markUsageReportRefresh(queryClient, input, ["codex", "claude"]);
    pruneUsageReportsForRuntimes(queryClient, ["claude", "codex"]);
    await queryClient.fetchQuery(usageReportQueryOptions(input, ["codex", "claude", "codex"]));
    pruneUsageReportsForRuntimes(queryClient, ["codex", "claude"]);
    await queryClient.fetchQuery(usageReportQueryOptions(input, ["claude", "codex"]));
    expect(requests).toEqual([{ ...input, refresh: true }]);

    markUsageReportRefresh(queryClient, input, ["codex", "claude"]);
    pruneUsageReportsForRuntimes(queryClient, ["claude"]);
    await queryClient.fetchQuery(usageReportQueryOptions(input, ["codex", "claude"]));
    expect(requests).toEqual([{ ...input, refresh: true }, input]);
  } finally {
    await connection.dispose();
  }
});
