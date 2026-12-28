import { expect, mock, test } from "bun:test";
import type { HostClient } from "@openducktor/host-client";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { QueryProvider } from "@/test-utils/query-provider";
import { settingsReview } from "./repository-sharing/repository-sharing-test-harness";
import { SettingsCheckoutOverrides } from "./settings-checkout-overrides";

test("edits only one runner variable and keeps empty and inherited values distinct", async () => {
  const review = settingsReview(
    { version: 1 },
    {
      runnerId: crypto.randomUUID(),
      sources: [
        { name: "environment", entry: "MODE", source: "runner" },
        { name: "environment", entry: "BUILD_JOBS", source: "server" },
      ],
      overrides: { environment: { MODE: "dev" } },
    },
  );
  review.effective.environment = { MODE: "dev", BUILD_JOBS: "8" };
  const save = mock<HostClient["workspaceSaveSettingsSnapshot"]>(async () => ({
    type: "saved",
    shared: "saved",
    preferences: "unchanged",
    workspaces: [],
    runtimeApplications: [],
  }));
  const connection = createTestClientConnection({
    client: { workspaceSaveSettingsSnapshot: save },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <SettingsCheckoutOverrides
        review={review}
        runnerName="Lab"
        workspaceId="repo"
        disabled={false}
      />
    </QueryProvider>,
  );
  try {
    const group = within(screen.getByRole("group", { name: "Environment variables" }));
    expect(group.getByText("This runner")).toBeDefined();
    expect(group.getByText("Workspace default")).toBeDefined();
    expect(
      group.queryByRole("button", { name: "Clear BUILD_JOBS in Environment variables" }),
    ).toBeNull();
    fireEvent.click(group.getByRole("button", { name: "Add variable" }));
    const create = within(screen.getByRole("dialog"));
    fireEvent.change(create.getByLabelText("Variable name"), {
      target: { value: "OPENDUCKTOR_CONFIG_DIR" },
    });
    expect(create.getByRole("button", { name: "Save variable" })).toHaveProperty("disabled", true);
    fireEvent.click(create.getByRole("button", { name: "Cancel" }));
    fireEvent.click(group.getByRole("button", { name: "Edit MODE in Environment variables" }));
    const dialog = within(screen.getByRole("dialog"));
    const submit = dialog.getByRole("button", { name: "Save variable" });
    fireEvent.change(dialog.getByLabelText("Value"), { target: { value: "" } });
    fireEvent.click(submit);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const checkout = { runnerId: review.runnerId, expectedRepoPath: "/repo" };
    expect(save.mock.calls[0]).toEqual([
      {
        workspaces: {
          repo: {
            checkout: {
              ...checkout,
              overrides: { environment: { MODE: { type: "set", value: "" } } },
            },
          },
        },
      },
      undefined,
      review.runnerId,
    ]);
    const clear = group.getByRole("button", { name: "Clear MODE in Environment variables" });
    await waitFor(() => expect(clear).toHaveProperty("disabled", false));
    fireEvent.click(clear);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1]).toEqual([
      {
        workspaces: {
          repo: {
            checkout: { ...checkout, overrides: { environment: { MODE: { type: "clear" } } } },
          },
        },
      },
      undefined,
      review.runnerId,
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    view.unmount();
    await connection.dispose();
  }
});
