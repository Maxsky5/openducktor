import { afterEach, expect, test } from "bun:test";
import type { MachineResources } from "@openducktor/contracts";
import {
  machineDiskFixture,
  machineResourcesFixture,
  memoryAlertFixture,
} from "@openducktor/frontend-core/test-support/machine-resources-fixture";
import { withRunnerResources } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { RunnerResourcesSection } from "./runner-resources";

afterEach(cleanup);

const show = (read: () => Promise<MachineResources>) => {
  const list = withRunnerResources();
  const runner = list.runners[0]!;
  const connection = createTestClientConnection({
    client: { runnersList: async () => list, runnerResourcesRead: read },
  });
  render(
    <QueryProvider connection={connection}>
      <RunnerResourcesSection runner={runner} />
    </QueryProvider>,
  );
};
const rows = () =>
  screen
    .getAllByRole("term")
    .map((term) => `${term.textContent}: ${term.nextElementSibling?.textContent}`);

test("shows every disk with its size, an alert as text, and the limits of the values", async () => {
  show(async () =>
    machineResourcesFixture({
      disks: [machineDiskFixture("WSL", 300), machineDiskFixture("C:", 48)],
      memoryAlerts: { status: "unavailable", reason: "No pressure data." },
      alerts: [memoryAlertFixture()],
    }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Resources" }));
  expect(await screen.findByText("452")).toBeTruthy();
  expect(rows()).toEqual([
    "CPU: 62%",
    "This computer is low on memory.Memory: 21 / 32 GB",
    "WSL: 200 / 500 GB",
    "C:: 452 / 500 GB",
  ]);
  expect(screen.getByTitle("No pressure data.").textContent).toBe("No memory alert");
});

test("loads without a value of 0, and a failed read shows its reason on each measure", async () => {
  const read = Promise.withResolvers<MachineResources>();
  show(() => read.promise);
  expect(await screen.findAllByText("Loading")).toHaveLength(3);
  read.reject(new Error("The module is missing."));
  const unavailable = await screen.findAllByTitle("The module is missing.");
  expect(unavailable.map((value) => value.textContent)).toEqual(Array(3).fill("Unavailable"));
});

test("shows the short values in the header until the user opens the rows", async () => {
  show(async () => machineResourcesFixture());
  const summary = await screen.findByRole("list", { name: "Resources of This computer" });
  await waitFor(() => expect(summary.textContent).toBe("CPU62%Memory21 / 32 GBDisk452 / 500 GB"));
  expect(screen.queryByRole("term")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Resources", expanded: false }));
  expect(screen.getByRole("button", { name: "Resources", expanded: true })).toBeTruthy();
  expect(screen.queryByRole("list")).toBeNull();
  expect(rows()).toEqual(["CPU: 62%", "Memory: 21 / 32 GB", "Disk: 452 / 500 GB"]);
});
