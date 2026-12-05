import { expect, test } from "bun:test";
import { render, screen } from "@testing-library/react";
import { AgentAssetRuntimeStatus } from "./agent-asset-runtime-status";
import { NO_NATIVE_FIELDS } from "@openducktor/frontend-core/test-support/agent-asset-fixtures";

test("shows failed and unavailable runtimes outside the table, with the reason", () => {
  render(
    <AgentAssetRuntimeStatus
      snapshots={[
        {
          runtimeKind: "claude",
          assets: {
            status: "loaded",
            definitions: [],
            nativeFields: NO_NATIVE_FIELDS,
            creatable: [],
          },
          connections: [],
          connectionsError: null,
        },
        {
          runtimeKind: "codex",
          assets: { status: "failed", reason: "Read failed." },
          connections: null,
          connectionsError: null,
        },
        {
          runtimeKind: "opencode",
          assets: { status: "unavailable", reason: "OpenCode runtime is disabled." },
          connections: null,
          connectionsError: null,
        },
      ]}
    />,
  );

  expect(screen.getByText(/Assets did not load\. Read failed\./)).toBeTruthy();
  expect(screen.getByText(/Not available\. OpenCode runtime is disabled\./)).toBeTruthy();
  expect(screen.queryByText(/Claude/)).toBeNull();
});
