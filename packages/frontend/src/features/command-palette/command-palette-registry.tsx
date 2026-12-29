import { createListeners } from "@openducktor/frontend-core/lib/listeners";
import { type PropsWithChildren, useState } from "react";
import type { CommandPalettePageCommand } from "./command-palette-types";
import { createShortcutLabelStore } from "../shortcuts/shortcut-label-store";
import {
  type CommandPaletteRegistry,
  CommandPaletteRegistryContext,
  isUnlisted,
} from "./command-palette-registry-context";

/** Command readers subscribe without rerendering registration owners. */
export function CommandPaletteRegistryProvider({ children }: PropsWithChildren) {
  const [registry] = useState<CommandPaletteRegistry>(() => {
    const commands = new Set<CommandPalettePageCommand>();
    let snapshot: readonly CommandPalettePageCommand[] | null = null;
    let listed: readonly CommandPalettePageCommand[] | null = null;
    const listeners = createListeners();
    let pending = false;
    const notify = () => {
      if (pending) return;
      pending = true;
      queueMicrotask(() => {
        pending = false;
        listeners.notify();
      });
    };
    const changed = (unlisted: boolean) => {
      snapshot = null;
      if (!unlisted) listed = null;
      notify();
    };
    return {
      get pageCommands() {
        return (snapshot ??= [...commands]);
      },
      get listedCommands() {
        return (listed ??= [...commands].filter((command) => !isUnlisted(command)));
      },
      subscribe: listeners.subscribe,
      registerPageCommand(command) {
        const unlisted = isUnlisted(command);
        commands.add(command);
        changed(unlisted);
        return () => {
          commands.delete(command);
          changed(unlisted);
        };
      },
      invalidatePageCommands: changed,
      shortcutLabels: createShortcutLabelStore(),
    };
  });
  return <CommandPaletteRegistryContext value={registry}>{children}</CommandPaletteRegistryContext>;
}
