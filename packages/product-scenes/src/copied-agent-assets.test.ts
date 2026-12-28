import { describe, expect, test } from "bun:test";
import {
  AFTER_CHANGE_NOTICE,
  ASSET_FORM_TEXT,
  ASSET_KIND_LABELS,
  ASSET_KINDS,
  ASSET_RUNTIMES,
  ASSETS_TEXT,
  assetsDescription,
  type AssetKind,
} from "./replicas/agent-assets/model";
import { RUNTIME_LABELS, type RuntimeKind } from "./sample/models";
import { WORKSPACE } from "./sample/workspace";
import { importProduct, readProductWords } from "./test-support/product-source";

const PAGE = "packages/frontend/src/pages/agent-assets";

// SAFETY: agent-asset-labels.ts exports these labels, and a missing export fails the test.
const labels = await importProduct<{
  KIND_LABELS: Record<AssetKind, { many: string; noun: string; nouns: string }>;
  LEVEL_LABELS: { user: string; repository: string };
  AFTER_CHANGE_NOTICE: string;
  runtimeLabel: (runtimeKind: RuntimeKind) => string;
}>(`${PAGE}/agent-asset-labels.ts`);
// SAFETY: agent-asset-schemas.ts exports the runtimes of the page, in the order of its columns.
const { AGENT_ASSET_RUNTIME_KINDS } = await importProduct<{
  AGENT_ASSET_RUNTIME_KINDS: readonly RuntimeKind[];
}>("packages/contracts/src/agent-asset-schemas.ts");
// The page, the table, and the form have their other words in their markup.
const words = await readProductWords(
  [
    "agent-assets-page.tsx",
    "agent-asset-table.tsx",
    "agent-asset-table-frame.tsx",
    "agent-asset-runtime-cell.tsx",
    "agent-asset-form-dialog.tsx",
    "agent-asset-form-sidebar.tsx",
    "agent-asset-form-sections.tsx",
    "agent-asset-form-choices.tsx",
    "agent-asset-form-pages.ts",
  ].map((file) => `${PAGE}/${file}`),
);

/** Whether the product shows `text`: as the text of an element, or as the string of a property. */
const shows = (text: string): boolean =>
  [`> ${text} <`, `>${text}<`, `"${text}"`].some((shown) => words.includes(shown));

/** The words of the form that the product builds from a label. */
const BUILT = new Set<string>([
  ASSET_FORM_TEXT.title,
  ASSET_FORM_TEXT.submit,
  ASSET_FORM_TEXT.description,
  ASSET_FORM_TEXT.addArgument,
  ASSET_FORM_TEXT.addHeader,
  ASSET_FORM_TEXT.user,
  ASSET_FORM_TEXT.repository,
]);

describe("the Agent assets page copied from the app", () => {
  test("the columns are the runtimes of the app, in their order and with their labels", () => {
    expect([...ASSET_RUNTIMES]).toEqual([...AGENT_ASSET_RUNTIME_KINDS]);
    for (const kind of ASSET_RUNTIMES) expect(labels.runtimeLabel(kind)).toBe(RUNTIME_LABELS[kind]);
  });

  test("the tabs and the page have the words of the app", () => {
    for (const kind of ASSET_KINDS)
      expect(labels.KIND_LABELS[kind]).toMatchObject(ASSET_KIND_LABELS[kind]);
    for (const text of [
      ASSETS_TEXT.title,
      ASSETS_TEXT.name,
      ASSETS_TEXT.connected,
      ASSETS_TEXT.signIn,
      ASSETS_TEXT.onlyYou,
    ])
      expect(shows(text), text).toBe(true);
    expect(labels.LEVEL_LABELS.repository).toBe(ASSETS_TEXT.repository);
    expect(words).toContain(
      assetsDescription(WORKSPACE).replace(WORKSPACE, "${activeWorkspace.workspaceName}"),
    );
  });

  test("the form has the words of the app", () => {
    for (const text of Object.values(ASSET_FORM_TEXT).filter((text) => !BUILT.has(text)))
      expect(shows(text), text).toBe(true);
    const { noun } = labels.KIND_LABELS.mcp_server;
    expect(`New ${noun}`).toBe(ASSET_FORM_TEXT.title);
    expect(`Create ${noun}`).toBe(ASSET_FORM_TEXT.submit);
    expect(words).toContain(ASSET_FORM_TEXT.description.replace(noun, "{kindLabel}"));
    expect(labels.LEVEL_LABELS.user).toBe(ASSET_FORM_TEXT.user);
    expect(labels.LEVEL_LABELS.repository).toBe(ASSET_FORM_TEXT.repository);
    expect(labels.AFTER_CHANGE_NOTICE).toBe(AFTER_CHANGE_NOTICE);
  });
});
