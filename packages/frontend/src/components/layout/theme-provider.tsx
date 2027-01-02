import type { SettingsSnapshot, Theme, ThemePreference } from "@openducktor/contracts";
import { themeAppearance } from "@openducktor/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type PropsWithChildren,
} from "react";
import { toast } from "sonner";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { applyThemeToDocument, readDocumentTheme } from "./theme-dom";
import {
  readSystemAppearance,
  resolveThemePreference,
  subscribeToSystemAppearance,
  type ThemeAppearance,
} from "./theme-preference";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";

type ThemeProviderState = {
  theme: Theme;
  /** The light or dark mode of the theme, for a library that knows only these two modes. */
  appearance: ThemeAppearance;
  themePreference: ThemePreference;
  setThemePreference: (preference: ThemePreference) => void;
};

type ConfirmedThemeState = {
  theme: ThemePreference;
  isRefreshing: boolean;
};

const ThemeProviderContext = createContext<ThemeProviderState | undefined>(undefined);
const SETTINGS_SNAPSHOT_QUERY_KEY = settingsSnapshotQueryOptions().queryKey;
// The provider renders the whole app, so it follows only the theme of the settings.
const readTheme = ({ theme }: SettingsSnapshot): ThemePreference => theme;
const replaceTheme = (
  _currentPreference: ThemePreference,
  nextPreference: ThemePreference,
): ThemePreference => nextPreference;

export function ThemeProvider({ children }: PropsWithChildren) {
  const queryClient = useQueryClient();
  const hostClient = useHostClient();
  const { data: savedTheme, fetchStatus } = useQuery({
    ...settingsSnapshotQueryOptions(),
    select: readTheme,
  });
  const fallbackTheme = useMemo(readDocumentTheme, []);
  const loadedTheme = savedTheme ?? fallbackTheme;
  const [themePreference, selectOptimisticTheme] = useReducer(replaceTheme, loadedTheme);
  const [systemAppearance, setSystemAppearance] = useState<ThemeAppearance>(readSystemAppearance);
  const persistedThemeRef = useRef(themePreference);
  const pendingThemeRef = useRef<ThemePreference | null>(null);
  const isPersistingRef = useRef(false);
  const confirmedThemeRef = useRef<ConfirmedThemeState | null>(null);
  const theme = resolveThemePreference(themePreference, systemAppearance);

  useEffect(() => subscribeToSystemAppearance(setSystemAppearance), []);

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  const writePersistedThemeToCache = useCallback(
    (newTheme: ThemePreference): void => {
      queryClient.setQueryData(
        SETTINGS_SNAPSHOT_QUERY_KEY,
        (current: SettingsSnapshot | undefined) => {
          if (!current) {
            return current;
          }

          return {
            ...current,
            theme: newTheme,
          };
        },
      );
    },
    [queryClient],
  );

  const refreshSettingsSnapshot = useCallback(
    (confirmedTheme: ThemePreference): void => {
      const confirmation = confirmedThemeRef.current;
      if (
        confirmation === null ||
        confirmation.theme !== confirmedTheme ||
        confirmation.isRefreshing
      ) {
        return;
      }

      confirmation.isRefreshing = true;
      void queryClient
        .fetchQuery({ ...settingsSnapshotQueryOptions(), staleTime: 0 })
        .catch((cause: unknown) => {
          console.error("Failed to refresh settings after persisting the theme.", cause);
        })
        .finally(() => {
          if (confirmedThemeRef.current?.theme === confirmedTheme) {
            confirmedThemeRef.current = null;
          }
        });
    },
    [queryClient],
  );

  useEffect(() => {
    const confirmation = confirmedThemeRef.current;
    if (confirmation !== null) {
      if (savedTheme === undefined) {
        return;
      }
      if (loadedTheme !== confirmation.theme) {
        writePersistedThemeToCache(confirmation.theme);
        refreshSettingsSnapshot(confirmation.theme);
        return;
      }
      if (fetchStatus !== "idle" || confirmation.isRefreshing) {
        return;
      }
      confirmedThemeRef.current = null;
    }

    persistedThemeRef.current = loadedTheme;
    if (isPersistingRef.current) {
      return;
    }

    // A reducer dispatch always renders again, even with the same theme.
    if (themePreference !== loadedTheme) selectOptimisticTheme(loadedTheme);
  }, [
    fetchStatus,
    loadedTheme,
    refreshSettingsSnapshot,
    savedTheme,
    themePreference,
    writePersistedThemeToCache,
  ]);

  const persistPendingThemes = useCallback(async (): Promise<void> => {
    if (isPersistingRef.current) {
      return;
    }

    isPersistingRef.current = true;
    try {
      while (pendingThemeRef.current !== null) {
        const nextTheme = pendingThemeRef.current;
        pendingThemeRef.current = null;

        if (nextTheme === persistedThemeRef.current) {
          continue;
        }

        try {
          await hostClient.setTheme(nextTheme);
        } catch (error) {
          console.error("Failed to persist theme change.", error);
          if (pendingThemeRef.current === null) {
            applyThemeToDocument(
              resolveThemePreference(persistedThemeRef.current, readSystemAppearance()),
            );
            selectOptimisticTheme(persistedThemeRef.current);
            toast.error("Theme change failed", {
              description: errorMessage(error),
            });
          }
          continue;
        }

        persistedThemeRef.current = nextTheme;
        confirmedThemeRef.current = { theme: nextTheme, isRefreshing: false };
        const cachedSnapshot = queryClient.getQueryData<SettingsSnapshot>(
          SETTINGS_SNAPSHOT_QUERY_KEY,
        );
        writePersistedThemeToCache(nextTheme);
        if (
          cachedSnapshot === undefined &&
          queryClient.getQueryState(SETTINGS_SNAPSHOT_QUERY_KEY)?.fetchStatus !== "fetching"
        ) {
          refreshSettingsSnapshot(nextTheme);
        }
      }
    } finally {
      isPersistingRef.current = false;
    }
  }, [hostClient, queryClient, refreshSettingsSnapshot, writePersistedThemeToCache]);

  const selectThemePreference = useCallback(
    (preference: ThemePreference): void => {
      pendingThemeRef.current = preference;
      applyThemeToDocument(resolveThemePreference(preference, readSystemAppearance()));
      selectOptimisticTheme(preference);
      void persistPendingThemes();
    },
    [persistPendingThemes],
  );

  const value = useMemo(
    () => ({
      theme,
      appearance: themeAppearance(theme),
      themePreference,
      setThemePreference: selectThemePreference,
    }),
    [selectThemePreference, theme, themePreference],
  );

  return <ThemeProviderContext.Provider value={value}>{children}</ThemeProviderContext.Provider>;
}

export const useTheme = () => {
  const context = use(ThemeProviderContext);

  if (context === undefined) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }

  return context;
};
