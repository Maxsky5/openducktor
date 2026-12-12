import { describe, expect, mock, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { AgentAssetCheckoutMissing, AgentAssetLoadFailed } from "./agent-asset-empty-state";

describe("AgentAssetLoadFailed", () => {
  test("names the runtimes whose assets did not load, and Try again reads them again", () => {
    const retry = mock(() => {});
    const view = render(
      <AgentAssetLoadFailed
        kind="mcp_server"
        failedRuntimes={["codex", "claude"]}
        othersLoaded
        isRetrying={false}
        onRetry={retry}
      />,
    );
    try {
      expect(screen.getByText(/The MCP servers of .+ did not load/)).toBeTruthy();
      expect(screen.queryByText("No MCP servers yet")).toBeNull();
      expect(
        screen.getByText(
          "The other runtimes have no MCP servers. See the cause above, then try again.",
        ),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(retry).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  test("disables Try again while the assets load again", () => {
    const view = render(
      <AgentAssetLoadFailed
        kind="skill"
        failedRuntimes={["claude"]}
        othersLoaded={false}
        isRetrying
        onRetry={() => {}}
      />,
    );
    try {
      expect(screen.getByText("The skills of Claude did not load")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Try again" }).hasAttribute("disabled")).toBe(true);
    } finally {
      view.unmount();
    }
  });
});

describe("AgentAssetCheckoutMissing", () => {
  test("tells the user to open the repository of the workspace again", () => {
    const view = render(<AgentAssetCheckoutMissing workspaceName="Shop" />);
    try {
      expect(screen.getByText("The assets of this workspace did not load")).toBeTruthy();
      expect(
        screen.getByText(
          'Workspace "Shop" has no repository folder on this computer. Open the repository again in Settings.',
        ),
      ).toBeTruthy();
    } finally {
      view.unmount();
    }
  });
});
