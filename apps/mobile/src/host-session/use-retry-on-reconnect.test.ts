import "@openducktor/frontend-core/test-support/dom-environment";
import { expect, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import { useRetryOnReconnect } from "./use-retry-on-reconnect";

test("retries once when the connection opens again, and not while it stays open", () => {
  let retries = 0;
  const retry = () => {
    retries += 1;
  };
  const view = renderHook(({ open }) => useRetryOnReconnect(open, retry), {
    initialProps: { open: true },
  });
  try {
    expect(retries).toBe(0);
    view.rerender({ open: false });
    view.rerender({ open: true });
    expect(retries).toBe(1);
    view.rerender({ open: true });
    expect(retries).toBe(1);
  } finally {
    view.unmount();
  }
});

type ReadState = { open: boolean; retry: (() => void) | null };

test("a reconnect without a failed read retries nothing", () => {
  let retries = 0;
  const retry = () => {
    retries += 1;
  };
  const initialProps: ReadState = { open: false, retry: null };
  const view = renderHook(({ open, retry }) => useRetryOnReconnect(open, retry), { initialProps });
  try {
    view.rerender({ open: true, retry: null });
    view.rerender({ open: true, retry });
    expect(retries).toBe(0);
  } finally {
    view.unmount();
  }
});
