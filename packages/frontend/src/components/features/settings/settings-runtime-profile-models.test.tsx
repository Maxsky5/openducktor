import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { afterEach, expect, test } from "bun:test";
import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { settingsSnapshotSchema, type RuntimeProfileSettings } from "@openducktor/contracts";
import { RuntimeProfileModels } from "./settings-runtime-profile-models";
import type { ProfileModelSelection } from "./settings-runtime-models";

afterEach(cleanup);

const profile: RuntimeProfileSettings = {
  id: "team",
  runtimeKind: "claude",
  name: "Team",
  enabled: true,
  arguments: [],
  environment: [],
  executablePath: "",
  loginFolder: null,
  disabledModels: [{ providerId: "gateway", modelIds: ["gone"] }],
};
const selection: ProfileModelSelection = {
  hasCheckout: true,
  workspaces: [],
  snapshot: settingsSnapshotSchema.parse({
    theme: "light",
    workspaces: {
      repo: {
        workspaceId: "repo",
        workspaceName: "Repo",
        checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
        defaultTargetBranch: { remote: "origin", branch: "main" },
        defaultModel: {
          runtimeKind: "claude",
          runtimeProfileId: "team",
          providerId: "gateway",
          modelId: "mini-alias",
        },
      },
    },
  }),
  resources: [
    {
      runtimeKind: "claude",
      runtimeProfileId: "team",
      isEnabled: true,
      isLoading: false,
      error: null,
      unavailableReason: null,
      retry: async () => {},
      catalog: {
        defaultModelsByProvider: {},
        models: ["gateway", "other"].flatMap((providerId) =>
          ["opus", "mini"].map((modelId) => ({
            providerId,
            modelId,
            modelName: modelId.toUpperCase(),
            aliases: [modelId + "-alias"],
            providerName: providerId,
            id: providerId + "/" + modelId,
            variants: [],
          })),
        ),
      },
    },
  ],
};

function renderEditor(open = true) {
  let draft = profile;
  function Editor() {
    const [current, update] = useState(profile);
    draft = current;
    return (
      <RuntimeProfileModels
        selection={selection}
        profile={current}
        disabled={false}
        onUpdateProfile={update}
      />
    );
  }
  render(<Editor />);
  if (open) fireEvent.click(screen.getByRole("button", { name: "Choose models" }));
  return () => draft.disabledModels;
}

function openActions(name = "Bulk actions") {
  fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Enter" });
  return {
    enable: screen.getByRole("menuitem", { name: "Enable all" }),
    disable: screen.getByRole("menuitem", { name: "Disable all" }),
  };
}

test("profile totals and both bulk actions include providers hidden by search", () => {
  const excluded = renderEditor();
  fireEvent.change(screen.getByLabelText("Search models"), { target: { value: "OTHER opus" } });
  expect(screen.getAllByRole("switch")).toHaveLength(1);
  expect(screen.getByRole("switch", { name: /OPUS .*other/ })).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Search models"), { target: { value: "OTHER" } });
  expect(screen.getAllByRole("switch")).toHaveLength(2);
  expect(screen.getByText("4 of 4 enabled")).toBeTruthy();
  const actions = openActions();
  expect(screen.getByText("4 models in this profile")).toBeTruthy();
  expect(screen.getByText(/1 unavailable model/)).toBeTruthy();
  fireEvent.click(actions.disable);
  expect(excluded()).toEqual([
    { providerId: "gateway", modelIds: ["gone", "mini", "opus"] },
    { providerId: "other", modelIds: ["mini", "opus"] },
  ]);
  expect(screen.getByText("0 of 4 enabled")).toBeTruthy();
  expect(openActions().disable.getAttribute("aria-disabled")).toBe("true");
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(excluded()).toEqual(profile.disabledModels);
  fireEvent.click(openActions().disable);
  fireEvent.click(screen.getByRole("switch", { name: /OPUS .*other/ }));
  expect(screen.getByText("1 of 4 enabled")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  fireEvent.click(openActions().enable);
  expect(excluded()).toBeUndefined();
  expect(openActions().enable.getAttribute("aria-disabled")).toBe("true");
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  expect(screen.queryByText("repo · Default model")).toBeNull();
});

test("the profile summarizes its choices and one action reveals the switches from each provider", () => {
  const excluded = renderEditor(false);
  expect(screen.getByText("4 of 4 enabled")).toBeTruthy();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("button", { name: "Bulk actions" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Choose models" }));
  for (const name of ["gateway", "other"]) {
    const region = within(screen.getByRole("region", { name }));
    expect(region.getAllByRole("switch")).toHaveLength(2);
    expect(region.getByText("2 of 2 enabled")).toBeTruthy();
  }
  fireEvent.click(screen.getByRole("switch", { name: /MINI .*gateway/ }));
  fireEvent.click(screen.getByRole("button", { name: "Hide models" }));
  expect(screen.getByText("3 of 4 enabled")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Search models" })).toBeNull();
  expect(excluded()).toEqual([{ providerId: "gateway", modelIds: ["gone", "mini"] }]);
  fireEvent.click(screen.getByRole("button", { name: "Choose models" }));
  expect(screen.getByRole("switch", { name: /MINI .*gateway/ }).getAttribute("aria-checked")).toBe(
    "false",
  );
  expect(screen.getByRole("switch", { name: /MINI .*other/ }).getAttribute("aria-checked")).toBe(
    "true",
  );
});

test("Undo returns focus to the closed Models heading after a bulk edit", () => {
  const excluded = renderEditor();
  fireEvent.click(openActions().disable);
  fireEvent.click(screen.getByRole("button", { name: "Hide models" }));
  const heading = screen.getByRole("button", { name: "Choose models" });
  expect(screen.getByText("0 of 4 enabled")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(excluded()).toEqual(profile.disabledModels);
  expect(document.activeElement).toBe(heading);
});

test("Enabled and Disabled show the current draft across providers", () => {
  renderEditor();
  fireEvent.click(screen.getByRole("switch", { name: /OPUS .*other/ }));
  fireEvent.click(screen.getByRole("radio", { name: "Enabled" }));
  expect(screen.getAllByRole("switch")).toHaveLength(3);
  fireEvent.click(screen.getByRole("radio", { name: "Disabled" }));
  expect(screen.getAllByRole("switch")).toHaveLength(1);
  expect(screen.getByRole("switch", { name: /OPUS .*other/ })).toBeTruthy();
});

test("a provider hidden by a bulk change returns keyboard focus to model search", () => {
  renderEditor();
  fireEvent.click(screen.getByRole("radio", { name: "Enabled" }));
  const actions = openActions("Model actions for other");
  actions.disable.focus();
  fireEvent.click(actions.disable);
  expect(screen.queryByRole("region", { name: "other" })).toBeNull();
  expect(document.activeElement === screen.getByLabelText("Search models")).toBe(true);
});

test("a filtered provider action changes its full list and tracks unavailable IDs and saved defaults", () => {
  const excluded = renderEditor();
  const search = screen.getByLabelText("Search models");
  fireEvent.change(search, { target: { value: "OPUS" } });
  expect(screen.getAllByRole("switch")).toHaveLength(2);
  const actions = openActions("Model actions for gateway");
  expect(screen.getByText("2 models from this provider")).toBeTruthy();
  expect(screen.getByText(/1 unavailable model/)).toBeTruthy();
  fireEvent.click(actions.disable);
  expect(excluded()).toEqual([{ providerId: "gateway", modelIds: ["gone", "mini", "opus"] }]);
  expect(screen.getByText("0 of 2 enabled")).toBeTruthy();
  const warning = screen.getByRole("button", { name: "1 saved default uses a disabled model" });
  expect(warning.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(warning);
  expect(screen.getByText("repo · Default model")).toBeTruthy();
  fireEvent.click(screen.getByRole("switch", { name: /OPUS .*gateway/ }));
  expect(excluded()).toEqual([{ providerId: "gateway", modelIds: ["gone", "mini"] }]);
  fireEvent.click(openActions("Model actions for gateway").enable);
  expect(excluded()).toBeUndefined();
  expect(screen.queryByText("repo · Default model")).toBeNull();
  expect(profile.disabledModels).toEqual([{ providerId: "gateway", modelIds: ["gone"] }]);
});

test("filters combine and keyboard focus follows switches that disappear", async () => {
  renderEditor();
  fireEvent.click(screen.getByRole("button", { name: "All providers" }));
  const provider = await screen.findByRole("combobox");
  fireEvent.keyDown(provider, { key: "ArrowDown" });
  fireEvent.keyDown(provider, { key: "Enter" });
  expect(screen.getByRole("button", { name: "gateway" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Enabled" }));
  const [first, last] = screen.getAllByRole("switch");
  expect(screen.getAllByRole("switch")).toHaveLength(2);
  first!.focus();
  fireEvent.click(first!);
  expect(document.activeElement === last).toBe(true);
  fireEvent.click(last!);
  expect(document.activeElement === screen.getByLabelText("Search models")).toBe(true);
  expect(screen.getByText("No models match these filters.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(screen.getAllByRole("switch")).toHaveLength(4);
  expect(screen.getByRole("radio", { name: "All" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByText("2 of 4 enabled")).toBeTruthy();
});

test("a profile refresh keeps the list open and reapplies the filters to the new choices", () => {
  const props = { profile, selection, disabled: false, onUpdateProfile: () => {} };
  const view = render(<RuntimeProfileModels {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Choose models" }));
  fireEvent.change(screen.getByLabelText("Search models"), { target: { value: "mini" } });
  fireEvent.click(screen.getByRole("radio", { name: "Enabled" }));
  expect(screen.getAllByRole("switch")).toHaveLength(2);
  screen.getByLabelText("Search models").focus();
  const loading = {
    ...selection,
    resources: [{ ...selection.resources[0]!, isLoading: true, catalog: null }],
  };
  view.rerender(<RuntimeProfileModels {...props} selection={loading} />);
  expect(screen.getByText("Loading models…")).toBeTruthy();
  expect(screen.queryByRole("switch")).toBeNull();
  const updated = { ...profile, disabledModels: [{ providerId: "gateway", modelIds: ["mini"] }] };
  view.rerender(<RuntimeProfileModels {...props} profile={updated} />);
  expect(screen.getByText("3 of 4 enabled")).toBeTruthy();
  expect(document.activeElement === screen.getByLabelText("Search models")).toBe(true);
  expect(screen.getAllByRole("switch")).toHaveLength(1);
  expect(screen.getByRole("switch", { name: /MINI .*other/ })).toBeTruthy();
});

test("only ambiguous names in a provider show the model ID next to the switch", () => {
  const resource = selection.resources[0]!;
  const catalog = resource.catalog!;
  const copy = { ...catalog.models[0]!, modelId: "opus-v2", id: "gateway/opus-v2" };
  const models = [...catalog.models, copy];
  const choices = { ...selection, resources: [{ ...resource, catalog: { ...catalog, models } }] };
  render(
    <RuntimeProfileModels
      selection={choices}
      profile={profile}
      disabled={false}
      onUpdateProfile={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Choose models" }));
  const gateway = within(screen.getByRole("region", { name: "gateway" }));
  expect(gateway.getByText("opus")).toBeTruthy();
  expect(gateway.getByText("opus-v2")).toBeTruthy();
  expect(gateway.queryByText("mini")).toBeNull();
  expect(within(screen.getByRole("region", { name: "other" })).queryByText("opus")).toBeNull();
});

test("incomplete or failed catalogs do not offer edits against cached models", () => {
  const failed = { ...selection, resources: [{ ...selection.resources[0]!, error: "Offline" }] };
  const props = {
    profile,
    disabled: false,
    onUpdateProfile: () => {
      throw new Error("Unexpected update");
    },
  };
  const view = render(<RuntimeProfileModels {...props} selection={failed} />);
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.getByRole("button", { name: "Reload models" })).toBeTruthy();
  view.rerender(
    <RuntimeProfileModels {...props} selection={selection} profile={{ ...profile, id: "draft" }} />,
  );
  expect(screen.getByText(/Save this profile/)).toBeTruthy();
  expect(screen.queryByRole("switch")).toBeNull();
});
