import { z } from "zod";
import { agentSessionScopeSchema, type AgentSessionScope } from "@openducktor/contracts";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import { type RawRouteParams, routeParam } from "@/navigation/route-params";
import { readRouteSessionIdentity } from "@/navigation/session-route-params";

/** The session that a session route opens. */
export type SessionRoute = {
  workspaceId: string;
  identity: AgentSessionIdentity;
  /** A Subagent session opens as a Read-only Session View. */
  readOnly: boolean;
  transcriptScope?: AgentSessionScope;
  pinSession?: true;
  sideChatId?: string;
  /** The route asks to scroll to and focus the pending input of the session. */
  focusPendingInput: boolean;
  /** The startup attempt whose inline creation steps show at the top of the transcript. */
  startupAttemptId: string | null;
};

export type SessionRouteResult = { ok: true; route: SessionRoute } | { ok: false; message: string };

/** Reads the session route params. A link without the full session identity cannot open. */
export const readSessionRoute = (raw: RawRouteParams): SessionRouteResult => {
  const workspaceId = routeParam(raw["workspaceId"]);
  const session = readRouteSessionIdentity(raw);
  if (workspaceId === null || !session.ok) {
    return {
      ok: false,
      message:
        workspaceId !== null && !session.ok && session.unknownRuntime
          ? `This app does not know the runtime "${session.unknownRuntime}". Update the app, then open the session again.`
          : "This link does not name a full session. Open the session again from its list.",
    };
  }
  const route: SessionRoute = {
    workspaceId,
    identity: session.identity,
    readOnly: routeParam(raw["readOnly"]) === "1",
    focusPendingInput: routeParam(raw["focus"]) === "pending-input",
    startupAttemptId: routeParam(raw["startupAttemptId"]),
  };
  const sideChatId = routeParam(raw["sideChatId"]);
  if (sideChatId) route.sideChatId = sideChatId;
  if (routeParam(raw["pinSession"]) === "1") route.pinSession = true;
  const transcriptScope = routeParam(raw["transcriptScope"]);
  if (route.readOnly && transcriptScope !== null) {
    try {
      const scope = agentSessionScopeSchema.parse(JSON.parse(transcriptScope));
      if (scope.workspaceId !== workspaceId) throw new Error("Workspace mismatch");
      route.transcriptScope = scope;
    } catch {
      return {
        ok: false,
        message:
          "This link has an invalid transcript scope. Open the subagent again from its parent session.",
      };
    }
  }
  return {
    ok: true,
    route,
  };
};

const routeTitleSchema = z.object({ title: z.string().optional(), task: z.string().optional() });

/** The navigation bar title of a session route on the first frame of its push. */
export type SessionRouteTitle = {
  /** The title that the opening row passed, or empty for a route without one, such as a link. */
  title: string;
  /** The session belongs to a task, so its title opens the task. */
  task: boolean;
};

/** Reads the title that a session route carries from the route that the navigator gives. */
export const readSessionRouteTitle = (route: {
  params?: object | undefined;
}): SessionRouteTitle => {
  const parsed = routeTitleSchema.safeParse(route.params ?? {});
  if (!parsed.success) return { title: "", task: false };
  return { title: parsed.data.title ?? "", task: parsed.data.task === "1" };
};

/** True while the route shows a started session in the place of its draft. */
export const sessionRouteReplacesDraft = (route: { params?: object | undefined }): boolean =>
  route.params !== undefined &&
  "replacesDraft" in route.params &&
  route.params.replacesDraft === "1";
