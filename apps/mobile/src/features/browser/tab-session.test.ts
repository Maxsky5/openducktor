import { expect, test } from "bun:test";
import { changeTabs, deviceTab, startTabs } from "./tab-session";

test("the list keeps independent device tabs, even for the same initial URL", () => {
  const url = "http://localhost:3000/";
  const first = startTabs(url);
  const a = first.devices[0]!;
  const b = deviceTab(url);
  const second = changeTabs(first, { type: "open", tab: b });
  const visited = changeTabs(second, {
    type: "visit",
    id: a.id,
    url: url + "inbox",
    title: "Inbox",
  });
  const list = changeTabs(visited, { type: "list" });
  expect(list.devices).toEqual([{ ...a, url: url + "inbox", title: "Inbox" }, b]);
  expect(list.selected?.id).toBe(b.id);
  const closed = changeTabs(list, { type: "close", kind: "device", id: a.id });
  expect(closed.devices).toEqual([b]);
  expect(closed.selected?.id).toBe(b.id);
  expect(changeTabs(closed, { type: "visit", id: a.id, url, title: "Late" })).toBe(closed);
});

test("cancel returns to the screen that opened the form and switching does not close a device tab", () => {
  const initial = startTabs(null);
  const open = changeTabs(initial, { type: "new" });
  expect(changeTabs(open, { type: "cancel" })).toEqual(initial);
  const tab = deviceTab("http://localhost:4173/", "original");
  const page = changeTabs(open, { type: "open", tab });
  expect(changeTabs(changeTabs(page, { type: "new" }), { type: "cancel" })).toEqual(page);
  const workspace = changeTabs(page, {
    type: "select",
    selection: { kind: "runner", id: "original", claim: false },
  });
  expect(workspace.devices).toEqual([tab]);
  const resumed = changeTabs(workspace, {
    type: "select",
    selection: { kind: "device", id: tab.id },
  });
  expect(resumed).toEqual(page);
  expect(changeTabs(resumed, { type: "close", kind: "device", id: tab.id })).toEqual(initial);
});

test("opening a device page in the workspace keeps the source tab and links the new tab", () => {
  const state = startTabs("http://localhost:3000/");
  const original = state.devices[0]!;
  const next = changeTabs(state, { type: "workspaceOpened", fromDevice: original.id, id: "other" });
  expect(next.devices).toEqual([{ ...original, returnTo: "other" }]);
  expect(next.selected).toEqual({ kind: "runner", id: "other", claim: true });
  const list = changeTabs(next, { type: "list" });
  const closed = changeTabs(list, { type: "close", kind: "runner", id: "other" });
  expect(closed.devices[0]?.id).toBe(original.id);
  expect(closed.selected).toBeNull();
});
