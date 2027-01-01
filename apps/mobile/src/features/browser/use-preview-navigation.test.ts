import "@openducktor/frontend-core/test-support/dom-environment";
import { expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { usePreviewNavigation } from "./use-preview-navigation";

test("reconnect starts the last committed page without replaying navigation", () => {
  const start = "http://localhost:3000/";
  const next = start + "inbox";
  const mount = (url: string) =>
    renderHook((address: string) => usePreviewNavigation(address, false), { initialProps: url });
  const { result, rerender, unmount } = mount(start);
  try {
    act(() =>
      result.current.onLocation({
        url: next,
        title: "Inbox",
        loading: false,
        back: true,
        forward: false,
      }),
    );
    rerender(next);
    expect(result.current.url).toBe(start);
    act(() => result.current.navigate("back"));
    expect(result.current.command.action).toBe("back");
  } finally {
    unmount();
  }
  const restored = mount(next);
  try {
    expect(restored.result.current.url).toBe(next);
    expect(restored.result.current.location.url).toBe(next);
    expect(restored.result.current.canGoBack).toBeFalse();
    expect(restored.result.current.command.id).toBe(0);
  } finally {
    restored.unmount();
  }
});
