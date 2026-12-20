import type { SessionNavigationGroup } from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";

/**
 * The entries of the session shortcuts. The numbered jump skips folded groups, and both shortcuts
 * skip Snoozed.
 */
export const sessionShortcutEntries = (
  groups: readonly SessionNavigationGroup[],
  collapsed: ReadonlySet<string>,
) => {
  const awake = groups.filter((group) => group.id !== "snoozed");
  return {
    numberedEntries: awake
      .filter((group) => !collapsed.has(group.id))
      .flatMap((group) => group.entries),
    cyclingEntries: awake.flatMap((group) => group.entries),
  };
};
