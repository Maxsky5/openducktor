import { describe, expect, mock, spyOn, test } from "bun:test";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { type ReactElement, Suspense, useState } from "react";
import { AppCrashShell } from "@/components/errors/app-crash-shell";
import { createCachedLoader, createLazyView } from "./lazy-view";

const TestView = ({ label }: { label: string }): ReactElement => <p>{label}</p>;

const withFallback = (view: ReactElement): ReactElement => (
  <Suspense fallback={<p>Loading</p>}>{view}</Suspense>
);

describe("createCachedLoader", () => {
  test("loads again after a failed load", async () => {
    const failure = new Error("chunk load failed");
    const loadModule = mock(async () => ({ default: TestView }));
    loadModule.mockRejectedValueOnce(failure);
    const loader = createCachedLoader("test view", loadModule);

    await expect(loader.load()).rejects.toThrow(failure);
    expect(loader.loaded()).toBeUndefined();
    await expect(loader.load()).resolves.toEqual({ default: TestView });
    expect(loadModule).toHaveBeenCalledTimes(2);
  });

  test("runs one load for a preload and the views that need it", async () => {
    const loadModule = mock(async () => ({ default: TestView }));
    const loader = createCachedLoader("test view", loadModule);

    loader.preload();
    expect(loader.load()).toBe(loader.load());
    await loader.load();
    loader.preload();

    expect(loader.loaded()).toEqual({ default: TestView });
    expect(loadModule).toHaveBeenCalledTimes(1);
  });
});

describe("createLazyView", () => {
  test("renders a ready view in its first render, without the fallback", async () => {
    const loader = createCachedLoader("test view", async () => ({ default: TestView }));
    const View = createLazyView(loader);
    await loader.load();

    render(withFallback(<View label="Ready" />));

    expect(screen.getByText("Ready")).toBeTruthy();
    expect(screen.queryByText("Loading")).toBeNull();
  });

  test("shows the fallback until the code of the view is ready", async () => {
    const pending = Promise.withResolvers<{ default: typeof TestView }>();
    const View = createLazyView(createCachedLoader("test view", () => pending.promise));

    render(withFallback(<View label="Ready" />));
    expect(screen.getByText("Loading")).toBeTruthy();

    await act(async () => pending.resolve({ default: TestView }));
    expect(await screen.findByText("Ready")).toBeTruthy();
    expect(screen.queryByText("Loading")).toBeNull();
  });

  test("keeps the state of a view that opened before its code was ready", async () => {
    const Counter = ({ label }: { label: string }): ReactElement => {
      const [count, setCount] = useState(0);
      return (
        <button type="button" onClick={() => setCount(count + 1)}>
          {label} {count}
        </button>
      );
    };
    const pending = Promise.withResolvers<{ default: typeof Counter }>();
    const View = createLazyView(createCachedLoader("test view", () => pending.promise));
    const view = render(withFallback(<View label="Count" />));
    await act(async () => pending.resolve({ default: Counter }));

    fireEvent.click(await screen.findByRole("button", { name: "Count 0" }));
    view.rerender(withFallback(<View label="Total" />));

    expect(screen.getByRole("button", { name: "Total 1" })).toBeTruthy();
  });

  test("loads the view on open after a failed preload, and reports the failure", async () => {
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    try {
      const failure = new Error("Failed to fetch dynamically imported module");
      const loadModule = mock(async () => ({ default: TestView }));
      loadModule.mockRejectedValueOnce(failure);
      const loader = createCachedLoader("test view", loadModule);
      const View = createLazyView(loader);

      loader.preload();
      await act(async () => {});
      expect(consoleError).toHaveBeenCalledWith(
        "[view-preload] Failed to preload the test view.",
        failure,
      );

      render(withFallback(<View label="Ready" />));
      expect(await screen.findByText("Ready")).toBeTruthy();
      expect(loadModule).toHaveBeenCalledTimes(2);
    } finally {
      consoleError.mockRestore();
    }
  });

  test("shows the error of a failed open, and a later load lets Retry show the view", async () => {
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    try {
      const failure = new Error("Failed to fetch dynamically imported module");
      const loadModule = mock(async () => ({ default: TestView }));
      loadModule.mockRejectedValueOnce(failure);
      const loader = createCachedLoader("test view", loadModule);
      const View = createLazyView(loader);

      await act(async () => {
        render(<AppCrashShell>{withFallback(<View label="Ready" />)}</AppCrashShell>);
      });
      expect(screen.getByTestId("fatal-error-message").textContent).toBe(failure.message);

      await loader.load();
      fireEvent.click(screen.getByTestId("fatal-error-retry"));
      expect(screen.getByText("Ready")).toBeTruthy();
      expect(loadModule).toHaveBeenCalledTimes(2);
    } finally {
      consoleError.mockRestore();
    }
  });
});
