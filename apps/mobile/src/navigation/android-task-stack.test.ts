import { expect, test } from "bun:test";
import type { ParamListBase, StackNavigationState } from "expo-router/react-navigation";
import {
  attachedTaskStackSnapshot,
  dropSessionPreloadUnlessSameParams,
  getAttachedTaskRouteKeys,
  parseAttachedTaskStackSnapshot,
  scopePreloadedRoutes,
  sessionOpenSchema,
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
const nextSession = { key: "session-2", name: "session" };
const toolCall = { key: "tool-call", name: "tool-call" };
const htmlPreview = { key: "html-preview", name: "html-preview" };
const fileView = { key: "file", name: "work/file" };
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
  expect(scopePreloadedRoutes(ready)).toBe(ready);

  const switched = stack(1, [
    tabs,
    { ...details, params: { ...owner, taskId: "different-task" } },
    preloadedChanges,
  ]);
  expect(scopePreloadedRoutes(switched).routes).toEqual(switched.routes.slice(0, 2));
});

test("removes inactive Changes in the update that leaves Task Details", () => {
  const exited = stack(1, [tabs, session, preloadedChanges]);
  expect(scopePreloadedRoutes(exited).routes).toEqual([tabs, session]);

  const opened = stack(3, [tabs, details, changes, diff]);
  expect(scopePreloadedRoutes(opened)).toBe(opened);
});

test("keeps the active task chain attached and excludes sheets and inactive routes", () => {
  expect(getAttachedTaskRouteKeys([tabs, details, changes, diff], 3)).toEqual(
    new Set(["details", "changes", "diff"]),
  );
  expect(
    getAttachedTaskRouteKeys([tabs, details, editSheet, session, preloadedChanges], 3),
  ).toEqual(new Set(["details"]));
});

test("reuses an empty set and stable empty snapshot on the root tabs", () => {
  expect(getAttachedTaskRouteKeys([tabs], 0)).toBe(getAttachedTaskRouteKeys([tabs, editSheet], 1));
  expect(attachedTaskStackSnapshot([tabs], 0)).toBe("");
  expect(attachedTaskStackSnapshot([tabs, editSheet], 1)).toBe("");

  expect(parseAttachedTaskStackSnapshot(attachedTaskStackSnapshot([tabs, session], 1))).toEqual({
    attachedRoutes: new Set(["session"]),
    topKey: "session",
    belowKey: "tabs",
  });

  const active = parseAttachedTaskStackSnapshot(
    attachedTaskStackSnapshot([tabs, details, changes], 2),
  );
  expect(active).toEqual({
    attachedRoutes: new Set(["details", "changes"]),
    topKey: "changes",
    belowKey: "details",
  });

  const behindSheet = parseAttachedTaskStackSnapshot(
    attachedTaskStackSnapshot([tabs, details, editSheet], 2),
  );
  expect(behindSheet).toEqual({
    attachedRoutes: new Set(["details"]),
    topKey: null,
    belowKey: null,
  });
});

test("keeps Session, tool call, HTML preview, and work views attached", () => {
  expect(
    parseAttachedTaskStackSnapshot(attachedTaskStackSnapshot([tabs, session, toolCall], 2)),
  ).toEqual({
    attachedRoutes: new Set(["session", "tool-call"]),
    topKey: "tool-call",
    belowKey: "session",
  });

  expect(
    parseAttachedTaskStackSnapshot(attachedTaskStackSnapshot([tabs, session, htmlPreview], 2)),
  ).toEqual({
    attachedRoutes: new Set(["session", "html-preview"]),
    topKey: "html-preview",
    belowKey: "session",
  });

  expect(
    parseAttachedTaskStackSnapshot(
      attachedTaskStackSnapshot([tabs, session, toolCall, fileView], 3),
    ),
  ).toEqual({
    attachedRoutes: new Set(["session", "tool-call", "file"]),
    topKey: "file",
    belowKey: "tool-call",
  });

  expect(
    parseAttachedTaskStackSnapshot(
      attachedTaskStackSnapshot([tabs, session, toolCall, editSheet], 3),
    ),
  ).toEqual({
    attachedRoutes: new Set(["session", "tool-call"]),
    topKey: null,
    belowKey: null,
  });

  expect(
    parseAttachedTaskStackSnapshot(
      attachedTaskStackSnapshot([tabs, session, toolCall, nextSession], 3),
    ),
  ).toEqual({
    attachedRoutes: new Set(["session", "tool-call", "session-2"]),
    topKey: "session-2",
    belowKey: "tool-call",
  });
});

const sessionA = { workspaceId: "workspace", externalSessionId: "a", title: "A" };
const preloadedSession = {
  ...session,
  key: "preloaded",
  params: sessionA,
  isPreloaded: true as const,
};

test("keeps a session preload only for a push with the same params", () => {
  const state = stack(0, [tabs, preloadedSession]);
  expect(dropSessionPreloadUnlessSameParams(state, { ...sessionA })).toBe(state);
  for (const params of [
    { ...sessionA, externalSessionId: "b" },
    { ...sessionA, focus: "pending-input" },
    undefined,
    null,
  ]) {
    expect(dropSessionPreloadUnlessSameParams(state, params).routes).toEqual([tabs]);
  }
});

test("drops only preloaded sessions, never an open one", () => {
  const open = stack(1, [tabs, { ...session, params: sessionA }]);
  expect(dropSessionPreloadUnlessSameParams(open, null)).toBe(open);
  const withChanges = stack(1, [tabs, details, preloadedChanges]);
  expect(dropSessionPreloadUnlessSameParams(withChanges, null)).toBe(withChanges);
});

test("reads the params of the actions that open a session", () => {
  const payload = { name: "session", params: sessionA };
  expect(sessionOpenSchema.safeParse({ type: "PUSH", payload }).data?.payload.params).toEqual(
    sessionA,
  );
  expect(sessionOpenSchema.safeParse({ type: "PRELOAD", payload }).success).toBe(false);
  expect(
    sessionOpenSchema.safeParse({ type: "PUSH", payload: { name: "tool-call" } }).success,
  ).toBe(false);
});

test("keeps a session preload only while the tabs are active, attached as its push", () => {
  const ready = stack(0, [tabs, preloadedSession]);
  expect(scopePreloadedRoutes(ready)).toBe(ready);
  expect(parseAttachedTaskStackSnapshot(attachedTaskStackSnapshot(ready.routes, 0))).toEqual({
    attachedRoutes: new Set(["preloaded"]),
    topKey: null,
    belowKey: null,
  });
  const covered = stack(1, [tabs, details, preloadedSession]);
  expect(scopePreloadedRoutes(covered).routes).toEqual([tabs, details]);
});
