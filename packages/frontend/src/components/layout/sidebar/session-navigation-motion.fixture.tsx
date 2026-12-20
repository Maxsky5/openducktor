// The session list in a real browser, for session-navigation-motion.browser.test.ts. The `groups`
// query parameter holds the sessions of the initial read, as JSON. The test then changes the
// sessions of each group with `window.setSessionGroups`. `alpha@task-1` is the session `alpha` in
// the row of the task `task-1`, which keeps the key of the task.
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type {
  SessionNavigationEntry,
  SessionNavigationGroupId,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { SessionNavigationTestProvider } from "./session-navigation.test-provider";
import { SessionNavigationList } from "./session-navigation-list.test-view";
import { navigationModel, workspaceSessionEntry } from "./session-navigation.test-support";

type SessionGroups = Partial<Record<SessionNavigationGroupId, string[]>>;

declare global {
  interface Window {
    setSessionGroups: (groups: SessionGroups) => void;
  }
}

const entryIn = (group: SessionNavigationGroupId, spec: string): SessionNavigationEntry => {
  const [id = spec, taskId] = spec.split("@");
  const entry = workspaceSessionEntry(id, {
    attention: group === "needs_you" ? ["question"] : [],
    status: group === "running" ? { kind: "running" } : { kind: "settled", failed: false },
    snooze: group === "snoozed" ? { snoozedAt: 0, wakeAt: null } : null,
  });
  if (taskId) entry.listKey = `task:alpha:${taskId}`;
  return entry;
};

const GROUP_IDS: readonly SessionNavigationGroupId[] = [
  "needs_you",
  "running",
  "recent",
  "snoozed",
];

const modelOf = (groups: SessionGroups) =>
  navigationModel(
    Object.fromEntries(
      GROUP_IDS.map((group) => [group, (groups[group] ?? []).map((id) => entryIn(group, id))]),
    ),
  );

function Fixture() {
  const [groups, setGroups] = useState<SessionGroups>(() =>
    JSON.parse(new URLSearchParams(location.search).get("groups") ?? "{}"),
  );
  window.setSessionGroups = (next) => flushSync(() => setGroups(next));
  return (
    <SessionNavigationTestProvider>
      <SessionNavigationList model={modelOf(groups)} onOpen={() => {}} onRetry={() => {}} />
    </SessionNavigationTestProvider>
  );
}

const container = document.getElementById("fixture");
if (!container) throw new Error("The browser test mount is missing.");
// With `height`, the list scrolls inside the mount, as in the sidebar.
const height = new URLSearchParams(location.search).get("height");
if (height) Object.assign(container.style, { height: `${height}px`, overflowY: "auto" });
const root = createRoot(container);
flushSync(() => root.render(<Fixture />));
