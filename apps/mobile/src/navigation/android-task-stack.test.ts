import { expect, test } from "bun:test";
import type { ParamListBase, StackNavigationState } from "expo-router/react-navigation";
import {
  getAttachedTaskRouteKeys,
  scopeTaskChangesPreload,
  TASK_DETAILS_SCREEN,
} from "./android-task-stack";

type State = StackNavigationState<ParamListBase>;

const owner = { workspaceId: "workspace", taskId: "task" };
const tabs = { key: "tabs", name: "(tabs)" };
const details = { key: "details", name: TASK_DETAILS_SCREEN, params: owner };
const changes = { key: "changes", name: "work/changes", params: owner };
const preloadedChanges = { ...changes, isPreloaded: true as const };
const diff = { key: "diff", name: "work/diff", params: { ...owner, path: "README.md" } };
const session = { key: "session", name: "session" };
const editSheet = { key: "edit", name: "edit-task" };

const stack = (index: number, routes: State["routes"]): State => ({
  index,
  routes,
  key: "stack",
  routeKeySeq: 10,
  routeNames: [...new Set(routes.map((route) => route.name))],
  stale: false,
  type: "stack",
});

test("keeps a Changes preload only for the task details that owns it", () => {
  const ready = stack(1, [tabs, details, preloadedChanges]);
  expect(scopeTaskChangesPreload(ready)).toBe(ready);

  const switched = stack(1, [
    tabs,
    { ...details, params: { ...owner, taskId: "different-task" } },
    preloadedChanges,
  ]);
  expect(scopeTaskChangesPreload(switched).routes).toEqual(switched.routes.slice(0, 2));
});

test("removes inactive Changes in the update that leaves Task Details", () => {
  const exited = stack(1, [tabs, session, preloadedChanges]);
  expect(scopeTaskChangesPreload(exited).routes).toEqual([tabs, session]);

  const opened = stack(3, [tabs, details, changes, diff]);
  expect(scopeTaskChangesPreload(opened)).toBe(opened);
});

test("keeps the active task chain attached and excludes sheets and inactive routes", () => {
  expect(getAttachedTaskRouteKeys([tabs, details, changes, diff], 3)).toEqual(
    new Set(["details", "changes", "diff"]),
  );
  expect(
    getAttachedTaskRouteKeys([tabs, details, editSheet, session, preloadedChanges], 3),
  ).toEqual(new Set(["details"]));
});
