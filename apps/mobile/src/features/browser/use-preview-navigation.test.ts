import "@openducktor/frontend-core/test-support/dom-environment";
import { expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { usePreviewNavigation } from "./use-preview-navigation";

test("reconnect starts the last committed page without replaying navigation", () => {
  const start = "http://localhost:3000/";
  const next = start + "inbox";
  const { result, rerender, unmount } = renderHook(
    ({ url, connected }) => usePreviewNavigation(url, connected, false),
    { initialProps: { url: start, connected: true } },
  );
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
    rerender({ url: next, connected: true });
    expect(result.current.url).toBe(start);
    act(() => result.current.navigate("back"));
    rerender({ url: next, connected: false });
    rerender({ url: next, connected: true });
    expect(result.current.url).toBe(next);
    expect(result.current.location.url).toBe(next);
    expect(result.current.canGoBack).toBeFalse();
    expect(result.current.command.id).toBe(0);
  } finally {
    unmount();
  }
});
