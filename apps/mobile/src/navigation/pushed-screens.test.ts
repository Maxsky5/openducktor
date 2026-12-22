import { describe, expect, test } from "bun:test";
import {
  canPushSingletonRoute,
  findAncestorStack,
  isPushedScreen,
  isRouteInView,
} from "./pushed-screens";

const route = (key: string, name: string) => ({ key, name });

describe("isPushedScreen", () => {
  test("knows sessions, the tool calls of a session, tasks, and work views", () => {
    expect(isPushedScreen("session")).toBe(true);
    // A swipe returns from the details of a call to its session.
    expect(isPushedScreen("tool-call")).toBe(true);
    expect(isPushedScreen("task/[workspaceId]/[taskId]")).toBe(true);
    expect(isPushedScreen("work/changes")).toBe(true);
    expect(isPushedScreen("composer-options")).toBe(false);
    expect(isPushedScreen("(tabs)")).toBe(false);
  });
});

describe("isRouteInView", () => {
  const tabs = route("tabs", "(tabs)");
  const session = route("session-1", "session");

  test("keeps a route in view under a sheet", () => {
    expect(isRouteInView([tabs, session, route("sheet", "composer-options")], "session-1")).toBe(
      true,
    );
  });

  test("takes a route out of view under a pushed screen", () => {
    expect(isRouteInView([tabs, session, route("changes", "work/changes")], "session-1")).toBe(
      false,
    );
  });

  test("keeps the active screen in view until a preloaded screen opens", () => {
    const files = route("files-1", "work/files");
    const preloaded = [tabs, session, { ...files, isPreloaded: true as const }];
    expect(isRouteInView(preloaded, session.key)).toBe(true);
    expect(isRouteInView(preloaded, files.key)).toBe(false);

    const opened = [tabs, session, files];
    expect(isRouteInView(opened, session.key)).toBe(false);
    expect(isRouteInView(opened, files.key)).toBe(true);
  });

  test("keeps a route that the routes do not hold yet in view", () => {
    expect(isRouteInView([tabs, session, route("changes", "work/changes")], "files-1")).toBe(true);
  });

  test("keeps the top route in view", () => {
    expect(isRouteInView([tabs, session], "session-1")).toBe(true);
  });
});

describe("canPushSingletonRoute", () => {
  test("allows pushing when another route is on top and skips duplicate top pushes", () => {
    expect(canPushSingletonRoute(undefined, "tool-call")).toBe(true);
    expect(
      canPushSingletonRoute(
        { index: 1, routes: [{ name: "(tabs)" }, { name: "session" }] },
        "tool-call",
      ),
    ).toBe(true);
    expect(
      canPushSingletonRoute(
        { index: 2, routes: [{ name: "(tabs)" }, { name: "session" }, { name: "tool-call" }] },
        "tool-call",
      ),
    ).toBe(false);
    expect(
      canPushSingletonRoute(
        { index: 1, routes: [{ name: "(tabs)" }, { name: "session" }, { name: "tool-call" }] },
        "tool-call",
      ),
    ).toBe(true);
  });
});

describe("findAncestorStack", () => {
  test("walks past tab and child stack navigators to find the ancestor stack owning the route", () => {
    const appStack = {
      id: "app",
      getState: () => ({
        type: "stack",
        index: 0,
        routeNames: ["(tabs)", "session", "new-chat"],
        routes: [{ name: "(tabs)" }],
      }),
      getParent: () => undefined,
    };
    const tabs = {
      id: "tabs",
      getState: () => ({
        type: "tab",
        index: 0,
        routeNames: ["(sessions)", "(tasks)"],
        routes: [{ name: "(sessions)" }],
      }),
      getParent: () => appStack,
    };
    const sessionsStack = {
      id: "sessions",
      getState: () => ({
        type: "stack",
        index: 0,
        routeNames: ["index"],
        routes: [{ name: "index" }],
      }),
      getParent: () => tabs,
    };

    expect(findAncestorStack(sessionsStack, "session").id).toBe("app");
    expect(() => findAncestorStack(sessionsStack, "unknown")).toThrow(
      'No stack above this screen has the screen "unknown".',
    );
  });

  test("matches freshly seeded Expo Router stack states whose type is undefined before first action", () => {
    const seededAppStack = {
      id: "seeded-app",
      getState: () => ({
        index: 0,
        routeNames: ["(tabs)", "session", "task/[workspaceId]/[taskId]"],
        routes: [{ name: "(tabs)" }],
      }),
      getParent: () => undefined,
    };
    const seededTabs = {
      id: "seeded-tabs",
      getState: () => ({
        index: 0,
        routeNames: ["(sessions)", "(tasks)"],
        routes: [{ name: "(sessions)" }],
      }),
      getParent: () => seededAppStack,
    };

    expect(findAncestorStack(seededTabs, "session").id).toBe("seeded-app");
    expect(findAncestorStack(seededTabs, "task/[workspaceId]/[taskId]").id).toBe("seeded-app");
  });
});
