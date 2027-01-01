import { expect, test } from "bun:test";
import type {
  AggregateUsageReport,
  UsageFigure,
  UsageReport,
  UsageReportReadInput,
} from "@openducktor/contracts";
import { testRunnersList } from "../test-support/runner-fixture";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { runnerQueryKeys } from "./runner-keys";
import {
  markUsageReportRefresh,
  pruneUsageReportsForRuntimes,
  usageReportQueryOptions,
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
  const input: UsageReportReadInput = { range: { kind: "last_30_days" }, runtime: null };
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

test("a list that arrives during a usage read allows one more read of a reconnected runner", async () => {
  const list = testRunnersList();
  const row = list.runners[0]!;
  const { runnerId, displayName } = row;
  const incomplete: AggregateUsageReport = {
    report: null,
    incomplete: true,
    contributors: [],
    missing: [{ runnerId, displayName, status: "offline", message: "Runner offline" }],
  };
  const requests: UsageReportReadInput[] = [];
  let revision = 0;
  let listArrives = false;
  const connection = createTestClientConnection({
    client: {
      usageReportRead: async (request) => {
        requests.push(request);
        if (listArrives)
          queryClient.setQueryData(runnerQueryKeys.list, { ...list, revision: ++revision });
        return incomplete;
      },
    },
  });
  const { queryClient } = connection;
  const input: UsageReportReadInput = { range: { kind: "last_30_days" }, runtime: null };
  try {
    queryClient.setQueryData(runnerQueryKeys.list, list);
    await queryClient.fetchQuery(usageReportQueryOptions(input, ["codex"]));
    expect(requests).toEqual([input]);

    listArrives = true;
    await queryClient.fetchQuery(usageReportQueryOptions(input, ["claude"]));
    expect(requests).toEqual([input, input, { ...input, refresh: true }]);
  } finally {
    await connection.dispose();
  }
});

const figure: UsageFigure = {
  tokens: { input: 1, cacheRead: 0, cacheWrite: 0, output: 0, processed: 1 },
  unmeasured: 0,
  sessions: 1,
  complete: true,
  cost: { usd: 0, state: "complete", unpricedTokens: 0 },
};
const readyReport: UsageReport = {
  timeZone: "UTC",
  range: { start: "2026-11-21", end: "2026-11-21" },
  granularity: "day",
  resultAt: "2026-11-21T10:00:00Z",
  pricing: { source: "models.dev", updatedAt: null, issue: null },
  totals: figure,
  periods: [],
  byRuntime: [],
  byModel: [],
  byProject: [],
  coverage: [],
};

test.each([
  { early: "without a report", report: null },
  {
    early: "without activity",
    report: { ...readyReport, totals: { ...figure, sessions: 0 } },
  },
])("an early answer $early waits for the other runners", async ({ report }) => {
  const pending = [{ runnerId: crypto.randomUUID(), displayName: "VPS" }];
  const answer = { report: null, incomplete: true, contributors: [], missing: [] };
  const shown: unknown[] = [];
  const connection = createTestClientConnection({
    client: {
      usageReportRead: async ({ readyRunners }) => {
        if (readyRunners) return { ...answer, report, pending };
        shown.push(connection.queryClient.getQueryData(options.queryKey));
        return { ...answer, report: readyReport };
      },
    },
  });
  const options = usageReportQueryOptions({
    range: { kind: "last_30_days" },
    runtime: null,
    readyRunners: true,
  });
  try {
    expect((await connection.queryClient.fetchQuery(options)).report).toEqual(readyReport);
    expect(shown).toEqual([undefined]);
  } finally {
    await connection.dispose();
  }
});

test("an explicit refresh also checks the history of the runners that were not ready", async () => {
  const requests: UsageReportReadInput[] = [];
  const answer = { report: readyReport, incomplete: true, contributors: [], missing: [] };
  const connection = createTestClientConnection({
    client: {
      usageReportRead: async (request) => {
        requests.push(request);
        return request.readyRunners
          ? { ...answer, pending: [{ runnerId: crypto.randomUUID(), displayName: "VPS" }] }
          : answer;
      },
    },
  });
  const { queryClient } = connection;
  const input: UsageReportReadInput = { range: { kind: "last_30_days" }, runtime: null };
  try {
    markUsageReportRefresh(queryClient, input, ["claude"]);
    await queryClient.fetchQuery(
      usageReportQueryOptions({ ...input, readyRunners: true }, ["claude"]),
    );
    expect(requests).toEqual([
      { ...input, refresh: true, readyRunners: true },
      { ...input, refresh: true },
    ]);
  } finally {
    await connection.dispose();
  }
});

test("a selection that changed before every runner answered reads the rest when it comes back", async () => {
  const vps = { runnerId: crypto.randomUUID(), displayName: "VPS" };
  const requests: UsageReportReadInput[] = [];
  const answer = { report: null, incomplete: true, contributors: [], missing: [] };
  let blocked = true;
  const fullRead = Promise.withResolvers<void>();
  const connection = createTestClientConnection({
    client: {
      usageReportRead: async (request, signal) => {
        requests.push(request);
        if (request.readyRunners) return { ...answer, report: readyReport, pending: [vps] };
        fullRead.resolve();
        if (blocked)
          await new Promise((_, reject) =>
            signal?.addEventListener("abort", () => reject(new Error("Canceled"))),
          );
        return answer;
      },
    },
  });
  const { queryClient } = connection;
  const input: UsageReportReadInput = { range: { kind: "last_30_days" }, runtime: null };
  const options = usageReportQueryOptions({ ...input, readyRunners: true }, ["claude"]);
  try {
    const first = queryClient.fetchQuery(options).catch(() => undefined);
    await fullRead.promise;
    expect(queryClient.getQueryData<AggregateUsageReport>(options.queryKey)?.pending).toHaveLength(
      1,
    );
    await queryClient.cancelQueries({ queryKey: options.queryKey });
    await first;

    blocked = false;
    expect(await queryClient.fetchQuery(options)).toEqual(answer);
    // The report of the ready runners still shows, so the next read asks for all runners at once.
    expect(requests).toEqual([{ ...input, readyRunners: true }, input, input]);
    await queryClient.fetchQuery(options);
    expect(requests).toHaveLength(3);
  } finally {
    await connection.dispose();
  }
});
