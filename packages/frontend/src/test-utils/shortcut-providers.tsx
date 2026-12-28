import type { PropsWithChildren } from "react";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { CommandPaletteRegistryProvider } from "@/features/command-palette/command-palette-registry";
import { ShortcutPreferencesProvider } from "@/features/shortcuts/shortcut-preferences-provider";
import type { AppPlatform } from "@openducktor/contracts";
import { useShortcutDispatch } from "@/features/shortcuts/use-shortcut-dispatch";

/** Runs shortcuts with a closed palette. */
export const useTestShortcutDispatch = (platform: AppPlatform) =>
  useShortcutDispatch({
    platform,
    isOpen: false,
    open: () => {},
    close: () => {},
    runAfterClose: (run) => run(),
  });

export function ShortcutTestProviders({
  connection,
  children,
}: PropsWithChildren<{ connection: ClientConnection }>) {
  return (
    <ClientConnectionProvider connection={connection}>
      <ShortcutPreferencesProvider>
        <CommandPaletteRegistryProvider>{children}</CommandPaletteRegistryProvider>
      </ShortcutPreferencesProvider>
    </ClientConnectionProvider>
  );
}
