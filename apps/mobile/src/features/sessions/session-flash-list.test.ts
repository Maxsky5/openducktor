import "@openducktor/frontend-core/test-support/dom-environment";
import { runInNewContext } from "node:vm";
import { act, renderHook } from "@testing-library/react";
import { expect, mock, test } from "bun:test";
import * as React from "react";
import type { ScrollView } from "react-native";
import { createSessionListTransitions } from "./session-list-transitions";

// Load the installed controller and layout manager with Android's platform config. Only the
// native platform and pixel measurements come from the test host. Bun cannot load Fabric.
const bundle = await Bun.build({
  entrypoints: [
    require.resolve("@shopify/flash-list/dist/recyclerview/RecyclerViewManager"),
    require.resolve("@shopify/flash-list/dist/recyclerview/hooks/useRecyclerViewController"),
  ],
  target: "node",
  format: "cjs",
  external: ["react-native", "react"],
  plugins: [
    {
      name: "android",
      setup(build) {
        build.onResolve({ filter: /\/native\/config\/PlatformHelper$/ }, () => ({
          path: require.resolve("@shopify/flash-list/dist/native/config/PlatformHelper.android"),
        }));
      },
    },
  ],
});

async function load(file: string) {
  const output = bundle.outputs.find((artifact) => artifact.path.endsWith(file));
  if (!output) throw new Error(`Missing FlashList bundle for ${file}`);
  const module = { exports: {} };
  runInNewContext(await output.text(), {
    module,
    require(name: string) {
      if (name === "react") return React;
      if (name === "react-native")
        return {
          Platform: { OS: "android" },
          I18nManager: { isRTL: false },
          PixelRatio: { getPixelSizeForLayoutSize: Math.round, roundToNearestPixel: Math.round },
        };
      throw new Error(`Unexpected FlashList dependency ${name}`);
    },
  });
  return module.exports;
}

// SAFETY: Each output comes from the installed entry point with the matching declaration.
const { RecyclerViewManager } = (await load(
  "RecyclerViewManager.js",
)) as typeof import("@shopify/flash-list/dist/recyclerview/RecyclerViewManager");
// SAFETY: The bundled hook and its declaration come from the same package entry point.
const { useRecyclerViewController } = (await load(
  "useRecyclerViewController.js",
)) as typeof import("@shopify/flash-list/dist/recyclerview/hooks/useRecyclerViewController");

function mountRunningPair(viewport = 704) {
  const before = ["needs", "running", "first", "second", "recent", "a", "b", "c", "d", "e"];
  const list = createSessionListTransitions();
  const resolve = mock((offset: number, diff: number) =>
    list.resolveAnchorCorrection(offset, diff, {
      header: 64,
      rows: manager.getChildContainerDimensions().height,
      footer: 0,
      paddingBottom: 104,
      viewport,
    }),
  );
  const manager = new RecyclerViewManager<string>({
    data: before,
    renderItem: () => null,
    keyExtractor: (item) => item,
    resolveAnchorCorrection: resolve,
  });
  const measure = (data: string[]) => {
    manager.updateProps({ ...manager.props, data });
    manager.processDataUpdate();
    manager.modifyChildrenLayout(
      data.map((key, index) => ({
        index,
        dimensions: {
          width: 360,
          height: ["needs", "running", "recent"].includes(key) ? 50 : 80,
        },
      })),
      data.length,
    );
  };
  manager.updateLayoutParams({ width: 360, height: viewport }, 64);
  measure(before);
  manager.updateScrollOffset(174);
  const scrollBy = mock();
  // SAFETY: Android uses the anchor for this correction. The hook never reads the scroll view.
  const scrollView = React.createRef<ScrollView>() as React.RefObject<ScrollView>;
  const hook = renderHook(() =>
    useRecyclerViewController(manager, null, scrollView, { current: { scrollBy } }),
  );
  const commit = () => act(() => hook.result.current.applyOffsetCorrection());
  commit();
  expect(manager.computeVisibleIndices().startIndex).toBe(2);
  return { before, manager, measure, commit, scrollBy, resolve, unmount: hook.unmount };
}

test.each(["first", "second"])(
  "Android clamps once when the %s Running session leaves",
  (leaving) => {
    const { before, manager, measure, commit, scrollBy, resolve, unmount } = mountRunningPair();
    try {
      measure(before.filter((key) => key !== leaving));
      commit();
      commit();
      expect(resolve.mock.calls).toEqual([[174, 0]]);
      expect(manager.getAbsoluteLastScrollOffset()).toBe(94);
      expect(scrollBy).not.toHaveBeenCalled();
      expect(manager.ignoreScrollEvents).toBe(false);
    } finally {
      unmount();
    }
  },
);

test("a moving anchor uses only the space left below the viewport", () => {
  const { before, measure, commit, scrollBy, resolve, unmount } = mountRunningPair(644);
  try {
    const after = before.filter((key) => key !== "first");
    after.splice(4, 0, "first");
    measure(after);
    commit();
    expect(resolve.mock.calls).toEqual([[174, 130]]);
    expect(scrollBy.mock.calls).toEqual([[60]]);
  } finally {
    unmount();
  }
});

test("a permission request keeps the Android anchor above the tab padding", () => {
  const { before, measure, commit, scrollBy, unmount } = mountRunningPair(644);
  try {
    const after = before.filter((key) => key !== "first");
    after.splice(1, 0, "first");
    measure(after);
    commit();
    expect(scrollBy.mock.calls).toEqual([[-50]]);
  } finally {
    unmount();
  }
});
