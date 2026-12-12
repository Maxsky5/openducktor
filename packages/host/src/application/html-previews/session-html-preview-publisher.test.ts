import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import { createSessionHtmlPreviewPublisher } from "./session-html-preview-publisher";

const caller = { runtime: "opencode" as const, runtimeSessionId: "sess-1" };
const source = { kind: "html" as const, html: "<main>Ready</main>" };

describe("createSessionHtmlPreviewPublisher", () => {
  test("refuses an unmanaged caller before the runner reads the workspace", async () => {
    const published: string[] = [];
    const publisher = createSessionHtmlPreviewPublisher(
      {
        resolve: () =>
          Effect.fail(
            new HostValidationError({ field: "caller", message: "The caller is not managed." }),
          ),
      },
      {
        // A workspace without a checkout fails on the runner. The caller error comes first.
        publish: ({ workspaceId }) =>
          Effect.suspend(() => {
            published.push(workspaceId);
            return Effect.fail(
              new HostValidationError({
                field: "checkout",
                message: "The workspace has no checkout.",
              }),
            );
          }),
      },
    );

    const error = await Effect.runPromise(
      Effect.flip(publisher.publish({ workspaceId: "ws-1", caller, title: "Ready", source })),
    );

    expect(error).toMatchObject({ field: "caller", message: "The caller is not managed." });
    expect(published).toEqual([]);
  });
});
