import { expect, test } from "bun:test";
import { branchAutoUpdateSnapshotSchema } from "./branch-auto-update-schemas";
import type { HostCommandInputRecord } from "./host-command-contracts";
import { repoConfigSchema, workspaceSettingsPatchSchema } from "./config-schemas";
import {
  REMOTE_BRANCH_AUTO_UPDATE_CAPABILITY,
  runnerCommandCapability,
} from "./remote-host-schemas";
import { readWire } from "./wire-reader";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

test("a workspace of an older host has automatic updates off, with 5 minutes", () => {
  const config = repoConfigSchema.parse({
    workspaceId: "repo",
    workspaceName: "Repo",
    defaultTargetBranch: { branch: "main" },
    checkouts: [],
  });
  expect(config.branchAutoUpdate).toEqual({ enabled: false, intervalMinutes: 5 });
});

test.each([
  [1, true],
  [1440, true],
  [0, false],
  [1441, false],
  [2.5, false],
])("an interval of %p minutes is valid: %p", (intervalMinutes, valid) => {
  const patch = { branchAutoUpdate: { intervalMinutes } };
  expect(workspaceSettingsPatchSchema.safeParse(patch).success).toBe(valid);
});

test("an older client skips the result kinds that it does not know", () => {
  const known = {
    runnerId: RUNNER_ID,
    result: { outcome: "up_to_date", branch: "main", checkedAt: "2027-01-01T00:00:00.000Z" },
  };
  const read = readWire(branchAutoUpdateSnapshotSchema, {
    workspaceId: "repo",
    checkouts: [known, { ...known, result: { ...known.result, outcome: "later" } }],
  });
  expect(read).toMatchObject({ status: "read", data: { checkouts: [known] } });
});

test("a workspace creation needs the capability only with the option", () => {
  const capability = (args: HostCommandInputRecord) =>
    runnerCommandCapability("workspace_provider_setup_commit", args);
  expect(capability({})).toBeUndefined();
  expect(capability({ branchAutoUpdate: { enabled: true, intervalMinutes: 5 } })).toBe(
    REMOTE_BRANCH_AUTO_UPDATE_CAPABILITY,
  );
});
