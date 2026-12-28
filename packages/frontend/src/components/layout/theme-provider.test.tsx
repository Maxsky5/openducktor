import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { SettingsSnapshot, Theme } from "@openducktor/contracts";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act, type ReactElement, useLayoutEffect, useState } from "react";
import { toast } from "sonner";
import type { HostClient } from "@openducktor/host-client";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { QueryProvider } from "@/test-utils/query-provider";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import { ThemeProvider, useTheme } from "./theme-provider";
import { installFakeMatchMedia, restoreMatchMedia } from "@/test-utils/fake-match-media";

interface QueryClientRefContract {
  current: QueryClient | null;
}

const ThemeHarness = (): ReactElement => {
  const { theme, themePreference, setThemePreference } = useTheme();

  return (
    <div>
      <output aria-label="Current theme">{theme}</output>
      <output aria-label="Current theme preference">{themePreference}</output>
      <button type="button" onClick={() => setThemePreference("dark")}>
        Dark
      </button>
      <button type="button" onClick={() => setThemePreference("light")}>
        Light
      </button>
      <button type="button" onClick={() => setThemePreference("system")}>
        System
      </button>
    </div>
  );
};

const ThemeProviderQueryHarness = ({
  onQueryClient,
  withSettingsSnapshot,
}: {
  onQueryClient: (queryClient: QueryClient) => void;
  withSettingsSnapshot: boolean;
}): ReactElement | null => {
  const queryClient = useQueryClient();
  const [isInitialized, setIsInitialized] = useState(false);

  useLayoutEffect(() => {
    if (withSettingsSnapshot) {
      queryClient.setQueryData(
        settingsSnapshotQueryOptions().queryKey,
        createSettingsSnapshotFixture({ theme: "light" }),
      );
    } else {
      queryClient.setQueryDefaults(settingsSnapshotQueryOptions().queryKey, { enabled: false });
    }
    onQueryClient(queryClient);
    setIsInitialized(true);
  }, [onQueryClient, queryClient, withSettingsSnapshot]);

  if (!isInitialized) {
    return null;
  }

  return (
    <ThemeProvider>
      <ThemeHarness />
    </ThemeProvider>
  );
};

type RenderThemeProviderOptions = {
  setTheme: HostClient["setTheme"];
  workspaceGetSettingsSnapshot?: HostClient["workspaceGetSettingsSnapshot"];
  withSettingsSnapshot?: boolean;
};

const renderThemeProvider = ({
  setTheme,
  workspaceGetSettingsSnapshot,
  withSettingsSnapshot = true,
}: RenderThemeProviderOptions) => {
  const queryClientRef: QueryClientRefContract = { current: null };
  const connection = createTestClientConnection({
    client: { setTheme, ...(workspaceGetSettingsSnapshot && { workspaceGetSettingsSnapshot }) },
  });

  render(
    <QueryProvider connection={connection}>
      <ThemeProviderQueryHarness
        onQueryClient={(client) => {
          queryClientRef.current = client;
        }}
        withSettingsSnapshot={withSettingsSnapshot}
      />
    </QueryProvider>,
  );

  if (queryClientRef.current === null) {
    throw new Error("Query client was not initialized");
  }
  return queryClientRef.current;
};

const selectThemesRapidly = (): void => {
  fireEvent.click(screen.getByRole("button", { name: "Dark" }));
  fireEvent.click(screen.getByRole("button", { name: "Light" }));
  fireEvent.click(screen.getByRole("button", { name: "Dark" }));
};

const flushQueryUpdates = async (): Promise<void> => {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const expectThemeState = (theme: Theme): void => {
  expect(screen.getByLabelText("Current theme").textContent).toBe(theme);
  expect(document.documentElement.classList.contains(theme)).toBe(true);
  expect(screen.getByLabelText("Current theme preference").textContent).toBe(theme);
};

const expectCachedTheme = (queryClient: QueryClient, theme: Theme): void => {
  expect(
    queryClient.getQueryData<SettingsSnapshot>(settingsSnapshotQueryOptions().queryKey)?.theme,
  ).toBe(theme);
};

afterEach(restoreMatchMedia);

describe("ThemeProvider", () => {
  test("updates the controlled theme before the settings snapshot is available", async () => {
    const persistence = Promise.withResolvers<void>();
    const setTheme = mock(async () => persistence.promise);

    renderThemeProvider({ setTheme, withSettingsSnapshot: false });
    expectThemeState("light");

    fireEvent.click(screen.getByRole("button", { name: "Dark" }));

    await waitFor(() => expectThemeState("dark"), { timeout: 1_000 });
  });

  test("keeps an initial snapshot load alive while theme persistence is pending", async () => {
    const initialLoad = Promise.withResolvers<SettingsSnapshot>();
    const persistence = Promise.withResolvers<void>();
    const setTheme = mock(async () => persistence.promise);

    const queryClient = renderThemeProvider({
      setTheme,
      workspaceGetSettingsSnapshot: async () => initialLoad.promise,
      withSettingsSnapshot: false,
    });
    const awaitedLoad = queryClient.fetchQuery(settingsSnapshotQueryOptions());

    fireEvent.click(screen.getByRole("button", { name: "Dark" }));

    await act(async () => {
      initialLoad.resolve(createSettingsSnapshotFixture({ theme: "light" }));
      await flushQueryUpdates();
    });

    const loadedSnapshot = await awaitedLoad;
    expect(loadedSnapshot.theme).toBe("light");
    expectThemeState("dark");
  });

  test("skips persistence when the selected theme is already authoritative", () => {
    const setTheme = mock(async () => undefined);

    renderThemeProvider({ setTheme });

    fireEvent.click(screen.getByRole("button", { name: "Light" }));

    expect(setTheme).not.toHaveBeenCalled();
    expectThemeState("light");
  });

  test("keeps the settings snapshot cache authoritative while persistence is in flight", async () => {
    const persistence = Promise.withResolvers<void>();
    const setTheme = mock(async () => persistence.promise);

    const queryClient = renderThemeProvider({ setTheme });

    fireEvent.click(screen.getByRole("button", { name: "Dark" }));

    expectCachedTheme(queryClient, "light");
    expectThemeState("dark");

    await act(async () => {
      persistence.resolve(undefined);
      await persistence.promise;
      await flushQueryUpdates();
    });

    expectCachedTheme(queryClient, "dark");
  });

  test("discards a stale settings refresh when theme persistence succeeds", async () => {
    const persistence = Promise.withResolvers<void>();
    const staleRefresh = Promise.withResolvers<SettingsSnapshot>();
    const authoritativeRefresh = Promise.withResolvers<SettingsSnapshot>();
    const loadStaleSnapshot = mock(async () => staleRefresh.promise);
    const loadAuthoritativeSnapshot = mock(async () => authoritativeRefresh.promise);
    let loadSnapshot = loadStaleSnapshot;
    const setTheme = mock(async () => persistence.promise);

    const queryClient = renderThemeProvider({
      setTheme,
      workspaceGetSettingsSnapshot: () => loadSnapshot(),
    });

    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    const refreshResult = queryClient.fetchQuery({
      ...settingsSnapshotQueryOptions(),
      staleTime: 0,
    });

    await act(async () => {
      persistence.resolve(undefined);
      await persistence.promise;
      await flushQueryUpdates();
    });

    expectCachedTheme(queryClient, "dark");
    expectThemeState("dark");

    await act(async () => {
      staleRefresh.resolve(createSettingsSnapshotFixture({ theme: "light" }));
      await refreshResult;
      loadSnapshot = loadAuthoritativeSnapshot;
      const authoritativeResult = queryClient.fetchQuery({
        ...settingsSnapshotQueryOptions(),
        staleTime: 0,
      });
      await flushQueryUpdates();
      authoritativeRefresh.resolve(createSettingsSnapshotFixture({ theme: "dark" }));
      await authoritativeResult;
      await flushQueryUpdates();
    });

    expect(loadStaleSnapshot).toHaveBeenCalledTimes(1);
    expect(loadAuthoritativeSnapshot).toHaveBeenCalledTimes(1);
    expectCachedTheme(queryClient, "dark");
    expectThemeState("dark");
  });

  test("keeps only one theme persistence request in flight during rapid changes", async () => {
    const persistence = Promise.withResolvers<void>();
    const setTheme = mock(async () => persistence.promise);

    renderThemeProvider({ setTheme });

    await act(async () => {
      selectThemesRapidly();
      await Promise.resolve();
    });

    expect(setTheme).toHaveBeenCalledTimes(1);
    await waitFor(() => expectThemeState("dark"), { timeout: 1_000 });

    await act(async () => {
      persistence.resolve(undefined);
      await persistence.promise;
      await flushQueryUpdates();
    });

    expect(setTheme).toHaveBeenCalledTimes(1);
  });

  test("keeps the newest theme when a superseded persistence request fails", async () => {
    const persistenceRequests: PromiseWithResolvers<void>[] = [];
    const setTheme = mock(async () => {
      const persistence = Promise.withResolvers<void>();
      persistenceRequests.push(persistence);
      return persistence.promise;
    });
    const consoleError = spyOn(console, "error").mockImplementation(() => undefined);
    const toastError = spyOn(toast, "error").mockImplementation(() => "toast-id");

    try {
      const queryClient = renderThemeProvider({ setTheme });

      await act(async () => {
        selectThemesRapidly();
        await Promise.resolve();
      });
      expect(setTheme).toHaveBeenCalledTimes(1);
      await waitFor(() => expectThemeState("dark"), { timeout: 1_000 });

      await act(async () => {
        persistenceRequests[0]?.reject(new Error("disk write failed"));
        await Promise.resolve();
      });

      await act(async () => {
        for (const persistence of persistenceRequests.slice(1)) {
          persistence.resolve(undefined);
        }
        await Promise.all(persistenceRequests.slice(1).map(({ promise }) => promise));
        await flushQueryUpdates();
      });

      expect(setTheme).toHaveBeenCalledTimes(2);
      expect(
        toastError.mock.calls.filter(([message]) => message === "Theme change failed"),
      ).toHaveLength(0);
      expectCachedTheme(queryClient, "dark");
      expectThemeState("dark");
    } finally {
      toastError.mockRestore();
      consoleError.mockRestore();
    }
  });

  test("rolls back to the persisted theme when the newest request fails", async () => {
    const persistence = Promise.withResolvers<void>();
    const setTheme = mock(async () => persistence.promise);
    const consoleError = spyOn(console, "error").mockImplementation(() => undefined);
    const toastError = spyOn(toast, "error").mockImplementation(() => "toast-id");

    try {
      const queryClient = renderThemeProvider({ setTheme });

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Dark" }));
        await flushQueryUpdates();
      });
      await waitFor(() => expect(screen.getByLabelText("Current theme").textContent).toBe("dark"), {
        timeout: 1_000,
      });

      await act(async () => {
        persistence.reject(new Error("disk write failed"));
        await Promise.resolve();
      });

      await waitFor(() => expectThemeState("light"), { timeout: 1_000 });
      expectCachedTheme(queryClient, "light");
      expect(toastError).toHaveBeenCalledWith("Theme change failed", {
        description: "disk write failed",
      });
    } finally {
      toastError.mockRestore();
      consoleError.mockRestore();
    }
  });

  test("accepts the loaded persisted theme after a pre-load request fails", async () => {
    const persistence = Promise.withResolvers<void>();
    const setTheme = mock(async () => persistence.promise);
    const consoleError = spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const queryClient = renderThemeProvider({ setTheme, withSettingsSnapshot: false });

      fireEvent.click(screen.getByRole("button", { name: "Dark" }));
      await act(async () => {
        persistence.reject(new Error("disk write failed"));
        await Promise.resolve();
      });

      act(() => {
        queryClient.setQueryData(
          settingsSnapshotQueryOptions().queryKey,
          createSettingsSnapshotFixture({ theme: "dark" }),
        );
      });

      await waitFor(() => expectThemeState("dark"), { timeout: 1_000 });
    } finally {
      consoleError.mockRestore();
    }
  });

  test("keeps an authoritative theme that loads before a pending request fails", async () => {
    const persistence = Promise.withResolvers<void>();
    const setTheme = mock(async () => persistence.promise);
    const consoleError = spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const queryClient = renderThemeProvider({ setTheme, withSettingsSnapshot: false });

      fireEvent.click(screen.getByRole("button", { name: "Dark" }));
      await waitFor(() => expect(screen.getByLabelText("Current theme").textContent).toBe("dark"), {
        timeout: 1_000,
      });

      await act(async () => {
        queryClient.setQueryData(
          settingsSnapshotQueryOptions().queryKey,
          createSettingsSnapshotFixture({ theme: "dark" }),
        );
        await flushQueryUpdates();
      });

      await act(async () => {
        persistence.reject(new Error("disk write failed"));
        await flushQueryUpdates();
      });

      expectThemeState("dark");
    } finally {
      consoleError.mockRestore();
    }
  });

  test("reconciles an authoritative settings snapshot after persistence succeeds", async () => {
    const setTheme = mock(async () => undefined);

    const queryClient = renderThemeProvider({ setTheme });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Dark" }));
      await flushQueryUpdates();
    });
    await waitFor(() => expect(screen.getByLabelText("Current theme").textContent).toBe("dark"), {
      timeout: 1_000,
    });

    act(() => {
      queryClient.setQueryData(
        settingsSnapshotQueryOptions().queryKey,
        createSettingsSnapshotFixture({ theme: "light" }),
      );
    });

    await waitFor(() => expectThemeState("light"), { timeout: 1_000 });
  });

  test("follows the operating system appearance while the system preference is selected", async () => {
    const setTheme = mock(async () => undefined);
    const query = installFakeMatchMedia(true);

    renderThemeProvider({ setTheme });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "System" }));
      await flushQueryUpdates();
    });

    await waitFor(
      () => {
        expect(screen.getByLabelText("Current theme").textContent).toBe("dark");
        expect(screen.getByLabelText("Current theme preference").textContent).toBe("system");
        expect(document.documentElement.classList.contains("dark")).toBe(true);
      },
      { timeout: 1_000 },
    );
    expect(setTheme).toHaveBeenCalledWith("system");

    act(() => {
      query.emit(false);
    });

    await waitFor(
      () => {
        expect(screen.getByLabelText("Current theme").textContent).toBe("light");
        expect(screen.getByLabelText("Current theme preference").textContent).toBe("system");
        expect(document.documentElement.classList.contains("light")).toBe(true);
      },
      { timeout: 1_000 },
    );
  });

  test("keeps an explicit preference when the operating system appearance changes", async () => {
    const setTheme = mock(async () => undefined);
    const query = installFakeMatchMedia(false);

    renderThemeProvider({ setTheme });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Light" }));
      await flushQueryUpdates();
    });
    await waitFor(() => expectThemeState("light"), { timeout: 1_000 });

    act(() => {
      query.emit(true);
    });

    await flushQueryUpdates();
    expectThemeState("light");
  });
});
