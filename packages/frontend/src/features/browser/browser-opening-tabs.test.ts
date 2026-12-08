import { describe, expect, test } from "bun:test";
import { type BrowserTabOwner, browserTabOwnerKey } from "@openducktor/contracts";
import type { BrowserTabsChange } from "@openducktor/frontend-core/browser/browser-tabs-store";
import {
  browserTabIdFixture,
  createBrowserTabSummaryFixture,
} from "@/test-utils/session-panel-fixtures";
import { createBrowserOpeningTabs } from "./browser-opening-tabs";

const OWNER: BrowserTabOwner = { kind: "task", workspaceId: "workspace-1", taskId: "task-1" };
const OTHER_OWNER: BrowserTabOwner = {
  kind: "task",
  workspaceId: "workspace-1",
  taskId: "task-2",
};
const OWNER_KEY = browserTabOwnerKey(OWNER);
const OTHER_OWNER_KEY = browserTabOwnerKey(OTHER_OWNER);
const TAB_1 = browserTabIdFixture(1);
const TAB_2 = browserTabIdFixture(2);

const createHarness = () => {
  let onChange: (change: BrowserTabsChange) => void = () => {};
  const opening = createBrowserOpeningTabs({
    onChange: (listener) => {
      onChange = listener;
      return () => {};
    },
  });
  return { opening, emit: (change: BrowserTabsChange) => onChange(change) };
};

describe("browser opening tabs", () => {
  test("keeps the opening tabs of each owner apart", () => {
    const { opening } = createHarness();

    opening.add(OWNER_KEY, TAB_1);
    opening.add(OTHER_OWNER_KEY, TAB_2);

    expect(opening.ids(OWNER_KEY)).toEqual(new Set([TAB_1]));
    expect(opening.ids(OTHER_OWNER_KEY)).toEqual(new Set([TAB_2]));
  });

  test("clears a tab when the host lists it or closes it", () => {
    const { opening, emit } = createHarness();
    opening.add(OWNER_KEY, TAB_1);
    emit({
      kind: "tab_added",
      tab: createBrowserTabSummaryFixture({ tabId: TAB_1, owner: OWNER }),
    });
    expect(opening.ids(OWNER_KEY)).toEqual(new Set());

    opening.add(OWNER_KEY, TAB_2);
    emit({ kind: "tab_closed", tabId: TAB_2, owner: OWNER });
    expect(opening.ids(OWNER_KEY)).toEqual(new Set());
  });

  test("tells each view when the set changes", () => {
    const { opening } = createHarness();
    let changes = 0;
    const unsubscribe = opening.subscribe(() => {
      changes += 1;
    });

    opening.add(OWNER_KEY, TAB_1);
    opening.remove(OWNER_KEY, TAB_1);
    unsubscribe();
    expect(changes).toBe(2);
  });
});
