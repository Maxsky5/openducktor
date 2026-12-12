import { expect, test } from "bun:test";
import { isValidElement, type ReactNode } from "react";
import type { RouteObject } from "react-router";
import { RouterProvider } from "react-router/dom";
import { App } from "./App";
import { SessionsPage } from "./pages/sessions/sessions-page";

function findRouteElement(routes: RouteObject[], path: string): ReactNode {
  for (const route of routes) {
    if (route.path === path) return route.element;
    const match = findRouteElement(route.children ?? [], path);
    if (match) return match;
  }
  return null;
}

function appRoutes(): RouteObject[] {
  const app = App({});
  if (!isValidElement<{ router: { routes: RouteObject[] } }>(app) || app.type !== RouterProvider) {
    throw new Error("App must provide its router through the DOM RouterProvider");
  }
  return app.props.router.routes;
}

test("Sessions is available without a lazy route or page-loading boundary", () => {
  const element = findRouteElement(appRoutes(), "/sessions");
  expect(isValidElement(element)).toBe(true);
  if (!isValidElement(element)) throw new Error("Missing route element for /sessions");
  expect(element.type).toBe(SessionsPage);
});
