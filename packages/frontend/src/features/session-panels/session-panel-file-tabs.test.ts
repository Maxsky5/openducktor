import { describe, expect, test } from "bun:test";
import {
  addNewPanelTab,
  emptySessionPanelLayout,
  fileEntryId,
  type FileTabEntry,
  keepFilePanelTab,
  movePanelTab,
  openFilePanelTab,
  type PanelTabEntry,
  pickFilePanelTab,
  reconcileSessionPanelLayout,
  type SessionPanelLayout,
  selectedPanelTabId,
  shownPanelTabs,
} from "./session-panel-layout";
import type { ToolTabKind } from "./panel-tab-kinds";
import { sessionPanelContext } from "@/test-utils/session-panel-fixtures";

const context = sessionPanelContext({
  ownerKind: "chat",
  selectionKey: "chat",
  unavailableKinds: new Set(),
});

const file = (relativePath: string) => ({ rootPath: "/repo", relativePath });

const toolEntry = (kind: ToolTabKind): PanelTabEntry => ({ id: kind, kind });

const layoutWith = (right: ToolTabKind[]): SessionPanelLayout => ({
  ...emptySessionPanelLayout(),
  panels: { right: right.map(toolEntry), bottom: [] },
});

const tabs = (layout: SessionPanelLayout, panel: "right" | "bottom") =>
  shownPanelTabs(layout, panel, context).map((tab) =>
    tab.kind === "file" ? `${tab.file.relativePath}${tab.isPreview ? " (preview)" : ""}` : tab.id,
  );

/** Opens a file from the Files tab. A new preview tab gets the view key of the file name. */
const openFile = (layout: SessionPanelLayout, name: string): SessionPanelLayout =>
  openFilePanelTab(layout, context, file(name), `view:${name}`);

const viewKeyOf = (layout: SessionPanelLayout, name: string): string | undefined => {
  const entry = layout.panels.right.find((candidate) => candidate.id === fileEntryId(file(name)));
  return entry?.kind === "file" ? entry.viewKey : undefined;
};

const selected = (layout: SessionPanelLayout, panel: "right" | "bottom") =>
  selectedPanelTabId(layout, panel, context);

describe("file tabs", () => {
  test("a new file opens as a preview tab at the end of the right panel", () => {
    const layout = openFile(layoutWith(["diffs", "files"]), "a.ts");

    expect(tabs(layout, "right")).toEqual(["diffs", "files", "a.ts (preview)"]);
    expect(selected(layout, "right")).toBe(fileEntryId(file("a.ts")));
  });

  test("the next opened file replaces the preview tab at its place", () => {
    let layout = openFile(layoutWith(["diffs"]), "a.ts");
    layout = { ...layout, panels: { ...layout.panels, right: [...layout.panels.right].reverse() } };

    layout = openFile(layout, "b.ts");

    expect(tabs(layout, "right")).toEqual(["b.ts (preview)", "diffs"]);
    expect(selected(layout, "right")).toBe(fileEntryId(file("b.ts")));
  });

  test("an open file keeps its tab and gets the selection in its panel", () => {
    let layout = pickFilePanelTab(
      addNewPanelTab(layoutWith(["diffs"]), context, "bottom"),
      context,
      "bottom",
      file("a.ts"),
    );
    layout = openFile(layout, "b.ts");

    layout = openFile(layout, "a.ts");

    expect(tabs(layout, "bottom")).toEqual(["a.ts"]);
    expect(tabs(layout, "right")).toEqual(["diffs", "b.ts (preview)"]);
    expect(selected(layout, "bottom")).toBe(fileEntryId(file("a.ts")));
  });

  test("the preview tab keeps its view key when it shows another file and when it is kept", () => {
    let layout = openFile(layoutWith(["diffs"]), "a.ts");
    layout = openFile(layout, "b.ts");
    expect(viewKeyOf(layout, "b.ts")).toBe("view:a.ts");

    layout = keepFilePanelTab(layout, fileEntryId(file("b.ts")));
    layout = openFile(layout, "c.ts");

    expect(viewKeyOf(layout, "b.ts")).toBe("view:a.ts");
    expect(viewKeyOf(layout, "c.ts")).toBe("view:c.ts");
  });

  test("a kept preview tab stays when the next file opens", () => {
    let layout = openFile(layoutWith(["diffs"]), "a.ts");
    layout = keepFilePanelTab(layout, fileEntryId(file("a.ts")));

    layout = openFile(layout, "b.ts");

    expect(tabs(layout, "right")).toEqual(["diffs", "a.ts", "b.ts (preview)"]);
  });

  test("a move to the bottom panel makes the preview tab a normal tab", () => {
    let layout = openFile(layoutWith(["diffs"]), "a.ts");

    layout = movePanelTab(layout, context, fileEntryId(file("a.ts")), "bottom", null);
    layout = openFile(layout, "b.ts");

    expect(tabs(layout, "bottom")).toEqual(["a.ts"]);
    expect(tabs(layout, "right")).toEqual(["diffs", "b.ts (preview)"]);
  });

  test("a picked file takes the place of the New tab as a normal tab", () => {
    let layout = addNewPanelTab(layoutWith(["diffs", "files"]), context, "right");
    layout = { ...layout, panels: { ...layout.panels, right: [...layout.panels.right].reverse() } };

    layout = pickFilePanelTab(layout, context, "right", file("a.ts"));

    expect(tabs(layout, "right")).toEqual(["a.ts", "files", "diffs"]);
    expect(selected(layout, "right")).toBe(fileEntryId(file("a.ts")));
  });

  test("a picked file that a tab of the other panel shows moves to the New tab", () => {
    let layout = openFile(layoutWith(["diffs"]), "a.ts");
    layout = addNewPanelTab(layout, context, "bottom");

    layout = pickFilePanelTab(layout, context, "bottom", file("a.ts"));

    expect(tabs(layout, "right")).toEqual(["diffs"]);
    expect(tabs(layout, "bottom")).toEqual(["a.ts"]);
    expect(selected(layout, "right")).toBe("diffs");
    expect(selected(layout, "bottom")).toBe(fileEntryId(file("a.ts")));
  });

  test("reconcile keeps every file tab, also after other tabs", () => {
    const entries: FileTabEntry[] = ["a.ts", "b.ts", "c.ts"].map((path) => ({
      id: fileEntryId(file(path)),
      kind: "file",
      file: file(path),
      isPreview: false,
    }));
    const layout: SessionPanelLayout = {
      ...layoutWith(["diffs"]),
      panels: { right: [{ id: "diffs", kind: "diffs" }, ...entries], bottom: [] },
      closedKinds: ["files"],
    };

    expect(reconcileSessionPanelLayout(layout, context)).toBe(layout);
  });

  test("a local file and a file of the folder with the same path get two tabs", () => {
    let layout = openFile(layoutWith([]), "a.ts");
    layout = keepFilePanelTab(layout, fileEntryId(file("a.ts")));

    layout = openFilePanelTab(layout, context, { ...file("a.ts"), access: "local" }, "view:local");

    expect(tabs(layout, "right")).toEqual(["a.ts", "a.ts (preview)"]);
  });
});
