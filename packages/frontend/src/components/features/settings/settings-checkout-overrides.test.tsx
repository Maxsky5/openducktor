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
      sources: [{ name: "environment", entry: "MODE", source: "runner" }],
      overrides: { environment: { MODE: "dev" } },
    },
  );
  review.effective.environment = { MODE: "dev" };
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
        environment={{ MODE: "server" }}
        disabled={false}
      />
    </QueryProvider>,
  );
  try {
    const group = within(screen.getByRole("group", { name: "Runner variables" }));
    expect(group.getByText("Runner override")).toBeDefined();
    fireEvent.click(group.getByRole("button", { name: "Edit MODE in Runner variables" }));
    fireEvent.change(group.getByLabelText("Variable name"), {
      target: { value: "OPENDUCKTOR_CONFIG_DIR" },
    });
    const submit = group.getByRole("button", { name: "Save runner variable" });
    expect(submit).toHaveProperty("disabled", true);
    fireEvent.change(group.getByLabelText("Variable name"), { target: { value: "MODE" } });
    fireEvent.change(group.getByLabelText("Value"), { target: { value: "" } });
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
    const clear = group.getByRole("button", { name: "Clear MODE in Runner variables" });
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
    expect(screen.getByText("MODE=server")).toBeDefined();
  } finally {
    view.unmount();
    await connection.dispose();
  }
});
