import { describe, expect, test } from "bun:test";
import { CONFIGURATION_TEXT } from "./replicas/settings/RepositoryConfiguration";
import { SETTINGS_SECTIONS } from "./replicas/settings/settings-sections";
import { SETTINGS_TEXT } from "./replicas/settings/SettingsDialog";
import { WORKSPACE, WORKSPACES } from "./sample/workspace";
import { FIRST_REPOSITORY_SECTION, FIRST_SECTION } from "./scenes/keyboard-shortcuts/sample";
import { importProduct, readProductWords } from "./test-support/product-source";

type Section = { id: string; label: string; icon: { displayName?: string } };

const SETTINGS = "packages/frontend/src/components/features/settings";

// SAFETY: settings-modal-constants.ts exports the sections, and a missing export fails the test.
const constants = await importProduct<{
  SETTINGS_SECTIONS: readonly Section[];
  repositorySectionsOf: (workspaceId: string) => readonly { id: string; label: string }[];
}>(`${SETTINGS}/settings-modal-constants.ts`);
// SAFETY: settings-modal-open-state.ts exports the first navigation of Settings.
const { INITIAL_NAVIGATION } = await importProduct<{
  INITIAL_NAVIGATION: { section: string; repositorySection: string };
}>(`${SETTINGS}/settings-modal-open-state.ts`);
// SAFETY: workspace-tile-appearance.ts exports this function, and a missing export fails the test.
const tiles = await importProduct<{
  deriveWorkspaceInitials: (name: string) => string;
}>("packages/frontend-core/src/workspaces/workspace-tile-appearance.ts");

describe("the Settings dialog copied from the app", () => {
  test("the menu lists the sections of the app with their icons", () => {
    expect(
      constants.SETTINGS_SECTIONS.map(({ label, icon }) => ({ label, icon: icon.displayName })),
    ).toEqual(SETTINGS_SECTIONS.map(({ label, Icon }) => ({ label, icon: Icon.displayName })));
  });

  test("Settings opens first on the Configuration of Repositories", () => {
    const section = constants.SETTINGS_SECTIONS.find(
      (entry) => entry.id === INITIAL_NAVIGATION.section,
    );
    const repository = constants
      .repositorySectionsOf("fieldnotes")
      .find((entry) => entry.id === INITIAL_NAVIGATION.repositorySection);
    expect(section?.label).toBe(FIRST_SECTION);
    expect(repository?.label).toBe(FIRST_REPOSITORY_SECTION);
  });

  test("the header and the footer have the words of the app", async () => {
    const dialog = await readProductWords([
      `${SETTINGS}/settings-dialog.tsx`,
      `${SETTINGS}/settings-modal-footer.tsx`,
    ]);
    expect(dialog).toContain(`<DialogTitle>${SETTINGS_TEXT.title}</DialogTitle>`);
    expect(dialog).toContain(`"${SETTINGS_TEXT.saving}" : "${SETTINGS_TEXT.save}"`);
    expect(dialog).toContain(`> ${SETTINGS_TEXT.cancel} </Button>`);
  });

  test("the Configuration section shows the words and the tile letters of the app", async () => {
    const source = await readProductWords([
      `${SETTINGS}/settings-repository-configuration-section.tsx`,
      "packages/frontend/src/components/features/repository/repository-control.tsx",
      "packages/frontend/src/components/features/repository/branch-auto-update-card.tsx",
      `${SETTINGS}/settings-branch-auto-update.tsx`,
      `${SETTINGS}/settings-workspace-tile-fields.tsx`,
      `${SETTINGS}/settings-workspace-tile-color-picker.tsx`,
    ]);
    for (const text of Object.values(CONFIGURATION_TEXT)) expect(source).toContain(text);
    expect(tiles.deriveWorkspaceInitials(WORKSPACE)).toBe(WORKSPACES[0].tile);
  });
});
