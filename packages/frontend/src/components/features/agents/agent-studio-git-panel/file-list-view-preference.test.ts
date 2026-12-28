import { afterEach, describe, expect, test } from "bun:test";
import { withCapturedConsole } from "@/test-utils/console-capture";
import {
  FILE_LIST_VIEW_MODE_STORAGE_KEY,
  readFileListViewMode,
  useFileListViewModeStore,
} from "./file-list-view-preference";

afterEach(() => {
  useFileListViewModeStore.setState({ viewMode: "tree" });
});

describe("readFileListViewMode", () => {
  test("uses tree view when no view is saved", () => {
    expect(readFileListViewMode()).toBe("tree");
  });

  test("reads the saved view", () => {
    localStorage.setItem(FILE_LIST_VIEW_MODE_STORAGE_KEY, "list");

    expect(readFileListViewMode()).toBe("list");
  });

  test("reports an invalid saved view and uses tree view", async () => {
    localStorage.setItem(FILE_LIST_VIEW_MODE_STORAGE_KEY, "grid");

    await withCapturedConsole("error", (calls) => {
      expect(readFileListViewMode()).toBe("tree");
      expect(calls).toHaveLength(1);
    });
  });
});

describe("useFileListViewModeStore", () => {
  test("saves a new view for the next app start", () => {
    useFileListViewModeStore.getState().setViewMode("list");

    expect(useFileListViewModeStore.getState().viewMode).toBe("list");
    expect(localStorage.getItem(FILE_LIST_VIEW_MODE_STORAGE_KEY)).toBe("list");
  });

  test("does nothing when the view does not change", () => {
    useFileListViewModeStore.getState().setViewMode("tree");

    expect(localStorage.getItem(FILE_LIST_VIEW_MODE_STORAGE_KEY)).toBeNull();
  });

  test("keeps the new view for this session when it cannot be saved", async () => {
    const storage = globalThis.localStorage;
    const failWrite = (): never => {
      throw new Error("Storage is full.");
    };
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { setItem: failWrite },
    });

    try {
      await withCapturedConsole("error", (calls) => {
        useFileListViewModeStore.getState().setViewMode("list");

        expect(useFileListViewModeStore.getState().viewMode).toBe("list");
        expect(calls).toHaveLength(1);
      });
    } finally {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
    }
  });
});
