import type { OdtCaller, OdtPublishHtmlInput, OdtPublishHtmlResult } from "@openducktor/contracts";
import { Effect } from "effect";
import type {
  ManagedCallerResolver,
  ManagedCallerResolverError,
} from "../agent-sessions/managed-caller-resolver";
import type {
  SessionHtmlPreviewPublishError,
  SessionHtmlPreviewService,
  SessionHtmlPreviewSource,
} from "./session-html-preview-service";

/** Publishes the HTML preview of a managed session for the MCP tool. */
export type SessionHtmlPreviewPublisher = {
  publish(input: {
    workspaceId: string;
    caller: OdtCaller;
    title: OdtPublishHtmlInput["title"];
    source: SessionHtmlPreviewSource;
  }): Effect.Effect<
    OdtPublishHtmlResult,
    SessionHtmlPreviewPublishError | ManagedCallerResolverError
  >;
};

/**
 * Checks on the server that the caller is a managed session of the workspace, then publishes on
 * the runner. A caller error comes before an error of the workspace, such as a missing checkout.
 */
export const createSessionHtmlPreviewPublisher = (
  managedCallers: Pick<ManagedCallerResolver, "resolve">,
  previews: Pick<SessionHtmlPreviewService, "publish">,
): SessionHtmlPreviewPublisher => ({
  publish: ({ caller, ...input }) =>
    managedCallers
      .resolve({ workspaceId: input.workspaceId, caller })
      .pipe(Effect.andThen(previews.publish(input))),
});
