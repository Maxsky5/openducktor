import { describe, expect, test } from "bun:test";
import {
  sharedSettingKey,
  type RepoAction,
  type RepoSharedSettingsReview,
  type SharedRepoSettingsSaveInput,
} from "@openducktor/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { clickAndSettle } from "@/test-utils/trigger-tooltip";
import { localConfig, openSharingMenu, renderHarness } from "./repository-sharing-test-harness";
import { settingsReview } from "@openducktor/frontend-core/test-support/settings-review-fixture";

const action = (id: string, name: string, command = `run ${id}`): RepoAction => ({
  id,
  icon: "play",
  name,
  command,
  runOnWorktreeCreate: false,
  waitBeforeAgentStart: false,
});

const install = action("install", "Install", "bun install");
const lint = action("lint", "Lint");
const own = action("own", "Own");

const rowNames = () =>
  within(screen.getByRole("list", { name: "Actions" }))
    .getAllByRole("listitem")
    .map((row) => row.querySelector(".truncate")?.textContent);

/** The name of the action that shows the Default badge. */
const defaultRowName = () =>
  screen.getByText("Default").closest("li")?.querySelector(".truncate")?.textContent;

const savedFile = (saves: SharedRepoSettingsSaveInput[]) => {
  fireEvent.click(screen.getByRole("button", { name: "Save shared" }));
  return waitFor(() => {
    expect(saves).toHaveLength(1);
    return saves[0]?.file;
  });
};

const renderActions = (
  file: { version: 1; actions?: RepoAction[] },
  local = localConfig({ actions: { items: [own], defaultActionId: "own" } }),
  review: Partial<RepoSharedSettingsReview> = {},
) => {
  const saves: SharedRepoSettingsSaveInput[] = [];
  const state = renderHarness(
    {
      workspaceGetSharedRepoSettings: async () => settingsReview(file, review),
      workspaceSaveSharedRepoSettings: async (input) => {
        saves.push(input);
        return { path: "/repo/.openducktor.json", revision: "file-2" };
      },
    },
    local,
  );
  return { saves, state };
};

describe("actions in the repository", () => {
  test("show first, each with its own control, then the local actions", async () => {
    renderActions({ version: 1, actions: [install, lint] });
    expect(await screen.findByRole("button", { name: "Install: In repository" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Lint: In repository" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save Own in repository" })).toBeTruthy();
    expect(rowNames()).toEqual(["Install", "Lint", "Own"]);
    expect(screen.getByRole("button", { name: "Move Lint down" }).hasAttribute("disabled")).toBe(
      true,
    );
    expect(screen.getByRole("button", { name: "Move Own up" }).hasAttribute("disabled")).toBe(true);
  });

  test("Save in repository adds one local action to the file", async () => {
    const { saves } = renderActions({ version: 1, actions: [install] });
    fireEvent.click(await screen.findByRole("button", { name: "Save Own in repository" }));
    expect(await screen.findByRole("button", { name: "Own: In repository" })).toBeTruthy();
    expect(await savedFile(saves)).toEqual({ version: 1, actions: [install, own] });
  });

  test("a server action keeps its override only while it exists", async () => {
    const { state } = await act(async () => renderActions({ version: 1 }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit Own" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Edited" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save action" }));
    expect(state.current.local.sharedSettingOverrides).toEqual([
      sharedSettingKey({ name: "actions", entry: "own" }),
    ]);
    // The server action replaces no other action, so its row shows no other value.
    expect(screen.queryByRole("button", { name: "Use it" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Delete Edited" }));
    expect(state.current.local.sharedSettingOverrides).toBeUndefined();
  });

  test("a move inside the repository group changes the file order only", async () => {
    const { saves, state } = renderActions({ version: 1, actions: [install, lint] });
    fireEvent.click(await screen.findByRole("button", { name: "Move Lint up" }));
    await waitFor(() => expect(rowNames()).toEqual(["Lint", "Install", "Own"]));
    expect(state.current.local.actions).toEqual({ items: [own], defaultActionId: "own" });
    expect(await savedFile(saves)).toEqual({ version: 1, actions: [lint, install] });
  });

  test("the delete button of a repository action removes it from the repository and the local actions", async () => {
    const hiddenLint = action("lint", "Lint", "run my lint");
    const { saves, state } = renderActions(
      { version: 1, actions: [install, lint] },
      localConfig({ actions: { items: [own, hiddenLint], defaultActionId: "own" } }),
    );
    // The local copy of Lint is hidden while the repository value applies.
    expect(await screen.findByRole("button", { name: "Lint: In repository" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete Lint" }));
    expect(rowNames()).toEqual(["Install", "Own"]);
    expect(state.current.local.actions.items).toEqual([own]);
    expect(await savedFile(saves)).toEqual({ version: 1, actions: [install] });
  });

  test("Remove from repository keeps the action as a local action", async () => {
    const { saves, state } = renderActions({ version: 1, actions: [install, lint] });
    const menu = await openSharingMenu(/^Lint: In repository$/);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Remove from repository" }));
    expect(await screen.findByRole("button", { name: "Save Lint in repository" })).toBeTruthy();
    expect(state.current.local.actions.items).toEqual([own, lint]);
    expect(await savedFile(saves)).toEqual({ version: 1, actions: [install] });
  });

  test("Use a server value copies the action and keeps it at its place", async () => {
    const { state } = renderActions({ version: 1, actions: [install, lint] });
    const menu = await openSharingMenu(/^Lint: In repository$/);
    await clickAndSettle(within(menu).getByRole("menuitem", { name: "Use a server value" }));
    expect(await screen.findByRole("button", { name: "Lint: Server value" })).toBeTruthy();
    expect(state.current.local.actions.items).toEqual([own, lint]);
    expect(state.current.local.sharedSettingOverrides).toEqual([
      sharedSettingKey({ name: "actions", entry: "lint" }),
    ]);
    expect(rowNames()).toEqual(["Install", "Lint", "Own"]);
    expect(screen.getByText(/Repository value:/)).toBeTruthy();
    // The trigger gets the focus back and opens its tooltip. Wait for it, so its updates run in act.
    await screen.findByRole("tooltip");
  });

  test("a repository action can be the default, and the choice stays local", async () => {
    const { state } = renderActions({ version: 1, actions: [install, lint] });
    fireEvent.click(await screen.findByRole("button", { name: "Set Lint as default" }));
    await waitFor(() => expect(defaultRowName()).toBe("Lint"));
    expect(state.current.local.actions).toEqual({ items: [own], defaultActionId: "lint" });
  });

  test("an action of an untrusted repository shows no hint under its row", async () => {
    renderHarness(
      {
        workspaceGetSharedRepoSettings: async () =>
          settingsReview({ version: 1, actions: [install] }, { trust: "untrusted" }),
      },
      localConfig(),
    );
    expect(
      await screen.findByRole("button", { name: "Install: In repository, not trusted" }),
    ).toBeTruthy();
    expect(screen.queryByText(/Trust the repository to use it/)).toBeNull();
  });

  test("no action is the default while the default is an action that only the runner has", async () => {
    const setup = action("setup", "Setup");
    const review = settingsReview({ version: 1 });
    const { state } = renderActions(
      { version: 1 },
      localConfig({ actions: { items: [lint, own], defaultActionId: null } }),
      {
        local: { actions: [{ position: 0, action: setup }], defaultActionId: "setup" },
        effective: {
          ...review.effective,
          actions: { items: [setup, lint, own], defaultActionId: "setup" },
        },
      },
    );
    expect(await screen.findByRole("button", { name: "Save Lint in repository" })).toBeTruthy();
    expect(screen.queryByText("Default")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Move Lint down" }));
    expect(state.current.local.actions.defaultActionId).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Set Lint as default" }));
    expect(defaultRowName()).toBe("Lint");
  });

  test("the default that an upgrade kept on the runner can be any repository action", async () => {
    const items = [install, lint];
    const review = settingsReview({ version: 1, actions: items });
    renderActions({ version: 1, actions: items }, localConfig(), {
      local: { defaultActionId: "lint" },
      effective: { ...review.effective, actions: { items, defaultActionId: "lint" } },
    });
    expect(await screen.findByRole("button", { name: "Set Install as default" })).toBeTruthy();
    expect(defaultRowName()).toBe("Lint");
    fireEvent.click(screen.getByRole("button", { name: "Set Install as default" }));
    expect(defaultRowName()).toBe("Install");
  });

  test("the first action becomes the default when the user deletes the default action", async () => {
    const review = settingsReview({ version: 1 });
    renderActions(
      { version: 1 },
      localConfig({ actions: { items: [lint, own], defaultActionId: "own" } }),
      {
        effective: {
          ...review.effective,
          actions: { items: [lint, own], defaultActionId: "own" },
        },
      },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Delete Own" }));
    expect(defaultRowName()).toBe("Lint");
  });

  test("the first action is the default when the local default names no action", async () => {
    renderActions({ version: 1, actions: [install] }, localConfig());
    expect(await screen.findByRole("button", { name: "Install: In repository" })).toBeTruthy();
    expect(defaultRowName()).toBe("Install");
    expect(screen.queryByRole("button", { name: "Set Install as default" })).toBeNull();
  });
});
