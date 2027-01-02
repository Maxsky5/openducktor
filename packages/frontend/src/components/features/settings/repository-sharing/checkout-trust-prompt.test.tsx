import { applyWorkflowLibraryChange } from "@openducktor/frontend-core/queries/workflow-library-changes";
import { workflowQueryKeys } from "@openducktor/frontend-core/queries/workflows";
import { builtinCompiledCatalogFixture } from "@openducktor/frontend-core/test-support/workflow-fixtures";
import { expect, mock, test } from "bun:test";
import type { SharedRepoSettingsTrustInput } from "@openducktor/contracts";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { testWorkspaceCheckout } from "@openducktor/frontend-core/test-support/runner-fixture";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { mockDialogExitMotion } from "@/test-utils/dialog-exit-motion";
import { QueryProvider } from "@/test-utils/query-provider";

import { settingsReview } from "@openducktor/frontend-core/test-support/settings-review-fixture";
import { CheckoutTrustPrompt } from "./checkout-trust-prompt";

const scope = testWorkspaceCheckout("/repo", "repo");
test("a stale approval requires review of the new commands and can be declined", async () => {
  const initial = settingsReview(
    { version: 1, environment: { MODE: "reviewed" } },
    {
      trust: "untrusted",
      commands: {
        digest: "first",
        items: [{ setting: "environment", values: { MODE: "reviewed" } }],
      },
    },
  );
  let latest = initial;
  const write = mock(async (input: SharedRepoSettingsTrustInput) => {
    if (input.decision.kind === "trust") {
      latest = {
        ...latest,
        reviewRevision: "review-2",
        commands: {
          digest: "second",
          items: [{ setting: "environment", values: { MODE: "changed" } }],
        },
      };
      throw new Error("The shared commands changed. Review them again.");
    }
    return (latest = { ...latest, trust: "declined" });
  });
  const connection = createTestClientConnection({
    client: {
      workspaceGetSharedRepoSettings: async () => latest,
      workspaceSetSharedRepoSettingsTrust: write,
    },
  });
  connection.queryClient.setQueryData(workflowQueryKeys.catalog, builtinCompiledCatalogFixture);
  const show = () =>
    render(
      <QueryProvider connection={connection}>
        <CheckoutTrustPrompt scope={scope} workspaceName="Repo" />
      </QueryProvider>,
    );
  const first = show();
  try {
    expect(
      await screen.findByRole("dialog", { name: "Do you trust this repository?" }),
    ).toBeDefined();
    expect(screen.queryByText(/Commands run on/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Review settings and commands" }));
    expect(screen.getByText('MODE="reviewed"')).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Trust and open" }));

    await screen.findByText('MODE="changed"');
    expect(write.mock.calls[0]?.[0]).toEqual({
      workspaceId: "repo",
      runnerId: scope.runnerId,
      expectedRepoPath: "/repo",
      decision: { kind: "trust", reviewRevision: "review-1", commandsDigest: "first" },
    });

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open without trusting" })).toHaveProperty(
        "disabled",
        false,
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Open without trusting" }));

    await waitFor(() => expect(screen.queryByRole("dialog") === null).toBe(true));
    expect(write.mock.calls[1]?.[0]?.decision).toEqual({ kind: "decline" });
  } finally {
    first.unmount();
  }

  const second = show();
  try {
    await waitFor(() => expect(connection.queryClient.isFetching()).toBe(0));
    expect(screen.queryByRole("dialog") === null).toBe(true);
  } finally {
    second.unmount();
    await connection.dispose();
  }
});

test("keeps the review in the prompt while it closes", async () => {
  const restore = mockDialogExitMotion();
  const connection = createTestClientConnection({
    client: {
      workspaceGetSharedRepoSettings: async () =>
        settingsReview({ version: 1, branchPrefix: "team" }, { trust: "untrusted" }),
    },
  });
  connection.queryClient.setQueryData(workflowQueryKeys.catalog, builtinCompiledCatalogFixture);
  const view = render(
    <QueryProvider connection={connection}>
      <CheckoutTrustPrompt scope={scope} workspaceName="Repo" />
    </QueryProvider>,
  );
  try {
    const dialog = await screen.findByRole("dialog", { name: "Do you trust this repository?" });
    const text = dialog.textContent;
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(dialog.getAttribute("data-state")).toBe("closed"));
    expect(dialog.isConnected).toBe(true);
    expect(dialog.textContent).toBe(text);
    await waitFor(() => expect(dialog.isConnected).toBe(false));
  } finally {
    view.unmount();
    restore();
    await connection.dispose();
  }
});

test("waits behind an open sheet, and comes over a launch dialog", async () => {
  const connection = createTestClientConnection({
    client: {
      workspaceGetSharedRepoSettings: async () =>
        settingsReview({ version: 1, branchPrefix: "team" }, { trust: "untrusted" }),
    },
  });
  connection.queryClient.setQueryData(workflowQueryKeys.catalog, builtinCompiledCatalogFixture);
  const ui = (sheetOpen: boolean, launching: boolean) => (
    <QueryProvider connection={connection}>
      <Sheet open={sheetOpen}>
        <SheetContent>
          <SheetTitle>Open sheet</SheetTitle>
        </SheetContent>
      </Sheet>
      <CheckoutTrustPrompt scope={scope} launching={launching} workspaceName="Repo" />
    </QueryProvider>
  );
  const prompt = () => screen.queryByRole("dialog", { name: "Do you trust this repository?" });
  const view = render(ui(true, false));
  try {
    await waitFor(() => expect(connection.queryClient.isFetching()).toBe(0));
    expect(prompt()).toBeNull();
    view.rerender(ui(false, false));
    await waitFor(() => expect(prompt()).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(prompt()).toBeNull());
    view.unmount();

    const launch = render(ui(true, true));
    await waitFor(() => expect(prompt()).not.toBeNull());
    launch.unmount();
  } finally {
    view.unmount();
    await connection.dispose();
  }
});

test("dismissal covers only the reviewed revision while the checkout stays open", async () => {
  const files = settingsReview(
    { version: 1, environment: { MODE: "first" } },
    { trust: "commands_changed" },
  );
  let latest = files;
  const connection = createTestClientConnection({
    client: { workspaceGetSharedRepoSettings: async () => latest },
  });
  connection.queryClient.setQueryData(workflowQueryKeys.catalog, builtinCompiledCatalogFixture);
  const view = render(
    <QueryProvider connection={connection}>
      <CheckoutTrustPrompt scope={scope} workspaceName="Repo" />
    </QueryProvider>,
  );
  try {
    const prompt = await screen.findByRole("dialog", { name: "Review commands" });
    expect(prompt.textContent).toContain(
      "The commands of Repo changed since you trusted this repository.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await applyWorkflowLibraryChange(connection.queryClient);
    expect(screen.queryByRole("dialog")).toBeNull();
    latest = settingsReview(
      { version: 1, environment: { MODE: "second" } },
      {
        trust: "commands_changed",
        reviewRevision: "review-2",
        commands: {
          digest: "second",
          items: [{ setting: "environment", values: { MODE: "second" } }],
        },
      },
    );
    await applyWorkflowLibraryChange(connection.queryClient);
    await screen.findByRole("dialog", { name: "Review commands" });
    fireEvent.click(screen.getByRole("button", { name: "Review settings and commands" }));
    expect(screen.getByText('MODE="second"')).toBeDefined();
  } finally {
    view.unmount();
    await connection.dispose();
  }
});
